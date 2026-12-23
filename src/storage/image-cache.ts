import { Logger } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { StorageDriver } from './storage-driver';

/** Types des images servies par le cache, selon l'extension de la clé. */
const IMAGE_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** Jamais gardés sur le disque du serveur : pièces d'identité (KYC), documents, flux HLS. */
const EXCLUDED = /\/(kyc|documents|hls)\//;

/** Délai minimal entre deux mises à jour de la date d'usage d'une image (éviction LRU). */
const TOUCH_EVERY_MS = 60 * 60 * 1000;

export interface ImageCacheOptions {
  /** Dossier du cache (créé au besoin). */
  path: string;
  /** Taille maximale du dossier, en octets : les images les moins utilisées partent en premier. */
  maxBytes: number;
  /** Adresse publique de l'API (liens des images). */
  publicApiUrl: string;
  /** Secret de signature des liens. */
  secret: string;
}

/**
 * Cache d'images sur le disque du serveur, devant le stockage (Wasabi) qui met ~1 s à répondre.
 * L'API donne des liens signés vers `/api/v1/img/…` ; la première demande d'une image la
 * récupère du stockage et la garde, les suivantes la servent directement du disque (~0,3 s
 * de moins qu'un aller-retour vers le stockage, souvent 1 s de gagnée par image).
 * Les liens restent signés et expirent comme ceux du stockage : une adresse devinée ne sert
 * rien. En cas d'erreur, le contrôleur renvoie vers le lien direct du stockage.
 */
export class ImageCache {
  private readonly logger = new Logger(ImageCache.name);
  private readonly root: string;
  private readonly secret: Buffer;
  private readonly inFlight = new Map<string, Promise<string>>();
  private writesSinceSweep = 0;
  private sweeping: Promise<void> | null = null;

  constructor(
    private readonly driver: StorageDriver,
    private readonly options: ImageCacheOptions,
  ) {
    this.root = resolve(options.path);
    this.secret = createHash('sha256')
      .update(`image-cache:${options.secret}`)
      .digest();
  }

  /** Cette clé passe-t-elle par le cache ? (image, hors données sensibles) */
  handles(key: string): boolean {
    return (
      extname(key).toLowerCase() in IMAGE_TYPES && !EXCLUDED.test(`/${key}`)
    );
  }

  private sign(token: string, expires: number): string {
    return createHmac('sha256', this.secret)
      .update(`${token}:${expires}`)
      .digest('base64url');
  }

  /** Lien signé vers le cache (mêmes règles de durée et de fenêtre stable que le stockage). */
  url(key: string, ttlSeconds: number, stableWindowSeconds?: number): string {
    const token = Buffer.from(key).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const start = stableWindowSeconds
      ? Math.floor(now / stableWindowSeconds) * stableWindowSeconds
      : now;
    const expires = start + ttlSeconds;
    const name = encodeURIComponent(key.split('/').pop() ?? 'image');
    return `${this.options.publicApiUrl}/api/v1/img/${token}/${name}?e=${expires}&s=${this.sign(token, expires)}`;
  }

  /** Vérifie un lien ; renvoie la clé de l'image, ou null si invalide, expiré ou hors cache. */
  verify(token: string, expires: number, signature: string): string | null {
    if (!Number.isFinite(expires) || expires < Date.now() / 1000) return null;
    const expected = Buffer.from(this.sign(token, expires));
    const actual = Buffer.from(signature);
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      return null;
    }
    const key = Buffer.from(token, 'base64url').toString();
    return this.handles(key) ? key : null;
  }

  contentType(key: string): string {
    return (
      IMAGE_TYPES[extname(key).toLowerCase()] ?? 'application/octet-stream'
    );
  }

  /** Lien direct vers le stockage (repli quand le cache échoue). */
  directUrl(key: string, ttlSeconds: number, stableWindowSeconds?: number) {
    return this.driver.signedUrl(key, ttlSeconds, stableWindowSeconds);
  }

  private fileFor(key: string): string {
    const h = createHash('sha256').update(key).digest('hex');
    return join(this.root, h.slice(0, 2), h + extname(key).toLowerCase());
  }

  /**
   * Chemin de l'image sur le disque du serveur, récupérée du stockage au premier appel.
   * Plusieurs demandes simultanées de la même image ne la récupèrent qu'une fois.
   */
  async file(key: string): Promise<string> {
    const path = this.fileFor(key);
    try {
      const s = await stat(path);
      if (Date.now() - s.mtimeMs > TOUCH_EVERY_MS) {
        const now = new Date();
        utimes(path, now, now).catch(() => undefined);
      }
      return path;
    } catch {
      // Pas encore en cache
    }
    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.fetch(key, path).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }

  private async fetch(key: string, path: string): Promise<string> {
    await mkdir(join(path, '..'), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    try {
      await this.driver.download(key, tmp);
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    if (++this.writesSinceSweep >= 50) {
      this.writesSinceSweep = 0;
      void this.sweep();
    }
    return path;
  }

  /** Flux de lecture d'une image du cache. */
  stream(path: string) {
    return createReadStream(path);
  }

  /** Ramène le dossier sous sa taille maximale (images les moins utilisées d'abord). */
  sweep(): Promise<void> {
    return (this.sweeping ??= this.doSweep().finally(() => {
      this.sweeping = null;
    }));
  }

  private async doSweep(): Promise<void> {
    try {
      const files: { path: string; size: number; used: number }[] = [];
      for (const dir of await readdir(this.root).catch(() => [])) {
        const sub = join(this.root, dir);
        for (const name of await readdir(sub).catch(() => [])) {
          const path = join(sub, name);
          const s = await stat(path).catch(() => null);
          if (!s?.isFile()) continue;
          // Fichier temporaire abandonné (arrêt pendant un téléchargement)
          if (name.endsWith('.tmp')) {
            if (Date.now() - s.mtimeMs > 60 * 60 * 1000) {
              await rm(path, { force: true });
            }
            continue;
          }
          files.push({ path, size: s.size, used: s.mtimeMs });
        }
      }
      let total = files.reduce((n, f) => n + f.size, 0);
      if (total <= this.options.maxBytes) return;
      // On descend à 90 % du plafond pour ne pas nettoyer à chaque nouvelle image
      const target = this.options.maxBytes * 0.9;
      files.sort((a, b) => a.used - b.used);
      for (const f of files) {
        if (total <= target) break;
        await rm(f.path, { force: true });
        total -= f.size;
      }
    } catch (e) {
      this.logger.warn(`Nettoyage du cache d'images impossible : ${String(e)}`);
    }
  }
}

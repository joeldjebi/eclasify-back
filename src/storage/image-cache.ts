import { Logger } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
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

/** Types des fichiers de lecture HLS servis par le cache des médias. */
const MEDIA_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.m4a': 'audio/mp4',
  '.ts': 'video/mp2t',
  '.aac': 'audio/aac',
};

/** Jamais gardés sur le disque du serveur : pièces d'identité (KYC), documents. */
const SENSITIVE = /\/(kyc|documents)\//;
/** Images : les fichiers du HLS (affiches comprises) passent par le cache des médias. */
const HLS = /\/hls\//;

/**
 * Largeurs proposées aux applis, en pixels : peu de tailles, pour que chaque variante serve à
 * beaucoup de fidèles. Une demande hors de cette liste reçoit l'image à sa taille d'origine.
 */
export const IMAGE_WIDTHS = [160, 320, 480, 720, 1080] as const;

/** Variante demandée : WebP (plus léger) et/ou largeur réduite. */
export interface ImageVariant {
  webp: boolean;
  width?: number;
}

/** Délai minimal entre deux mises à jour de la date d'usage d'une image (éviction LRU). */
const TOUCH_EVERY_MS = 60 * 60 * 1000;

export interface ImageCacheOptions {
  /**
   * « image » (pochettes, logos… : `/api/v1/img/…`) ou « media » (début des flux HLS : fichier
   * d'initialisation et premiers segments, playlists : `/api/v1/seg/…`). Par défaut « image ».
   */
  kind?: 'image' | 'media';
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
  private readonly kind: 'image' | 'media';
  private readonly types: Record<string, string>;
  private readonly inFlight = new Map<string, Promise<string>>();
  private writesSinceSweep = 0;
  private sweeping: Promise<void> | null = null;

  constructor(
    private readonly driver: StorageDriver,
    private readonly options: ImageCacheOptions,
  ) {
    this.root = resolve(options.path);
    this.kind = options.kind ?? 'image';
    this.types = this.kind === 'image' ? IMAGE_TYPES : MEDIA_TYPES;
    // Secret propre à chaque cache : un lien d'un cache ne vaut rien pour l'autre
    this.secret = createHash('sha256')
      .update(`${this.kind}-cache:${options.secret}`)
      .digest();
    // Bibliothèque d'images chargée dès le démarrage (~1 s la première fois), pas à la 1re image
    if (this.kind === 'image') import('sharp').catch(() => undefined);
  }

  /** Cette clé passe-t-elle par ce cache ? (bon type de fichier, hors données sensibles) */
  handles(key: string): boolean {
    const path = `/${key}`;
    if (!(extname(key).toLowerCase() in this.types) || SENSITIVE.test(path)) {
      return false;
    }
    return this.kind === 'media' || !HLS.test(path);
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
    const name = encodeURIComponent(key.split('/').pop() ?? 'fichier');
    const route = this.kind === 'image' ? 'img' : 'seg';
    return `${this.options.publicApiUrl}/api/v1/${route}/${token}/${name}?e=${expires}&s=${this.sign(token, expires)}`;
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
    return this.types[extname(key).toLowerCase()] ?? 'application/octet-stream';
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

  /**
   * Image à servir pour cette variante : convertie en WebP et/ou réduite à la largeur demandée
   * (jamais agrandie), gardée sur le disque à côté de l'originale. Les GIF (animés) restent tels
   * quels. Si la conversion échoue, l'originale est servie.
   */
  async variant(
    key: string,
    variant: ImageVariant,
  ): Promise<{ path: string; type: string }> {
    const original = await this.file(key);
    const ext = extname(key).toLowerCase();
    const plain = { path: original, type: this.contentType(key) };
    if ((!variant.webp && !variant.width) || ext === '.gif') return plain;

    const format = variant.webp ? 'webp' : ext === '.png' ? 'png' : 'jpeg';
    const out = `${original.slice(0, -ext.length)}-${variant.width ?? 'o'}.${format === 'jpeg' ? 'jpg' : format}`;
    const type = format === 'webp' ? 'image/webp' : this.contentType(key);
    try {
      await stat(out);
      return { path: out, type };
    } catch {
      // Variante pas encore produite
    }
    let pending = this.inFlight.get(out);
    if (!pending) {
      pending = this.render(original, out, format, variant.width).finally(() =>
        this.inFlight.delete(out),
      );
      this.inFlight.set(out, pending);
    }
    try {
      return { path: await pending, type };
    } catch (e) {
      this.logger.warn(`Variante de ${key} impossible : ${String(e)}`);
      return plain;
    }
  }

  private async render(
    original: string,
    out: string,
    format: 'webp' | 'png' | 'jpeg',
    width?: number,
  ): Promise<string> {
    // Chargé à la demande (bibliothèque native) ; module CommonJS sans « default » ici
    const mod = await import('sharp');
    const sharp = mod.default ?? (mod as unknown as typeof mod.default);
    const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
    try {
      let img = sharp(original, { failOn: 'none' }).rotate();
      if (width) img = img.resize({ width, withoutEnlargement: true });
      img =
        format === 'webp'
          ? img.webp({ quality: 75, effort: 4 })
          : format === 'png'
            ? img.png({ compressionLevel: 9 })
            : img.jpeg({ quality: 80, mozjpeg: true });
      await img.toFile(tmp);
      await rename(tmp, out);
      return out;
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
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

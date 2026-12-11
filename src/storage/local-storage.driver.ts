import { createHmac, timingSafeEqual } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { StorageDriver } from './storage-driver';

/**
 * Stockage sur disque, pour le développement et les tests.
 * Les fichiers sont servis par FilesController via des liens signés qui expirent.
 */
export class LocalStorageDriver implements StorageDriver {
  private readonly root: string;

  constructor(
    rootPath: string,
    private readonly signingSecret: string,
    private readonly publicApiUrl: string,
  ) {
    this.root = resolve(rootPath);
  }

  /** Chemin absolu d'une clé, sans possibilité de sortir du dossier racine. */
  pathFor(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) {
      throw new Error(`Clé de stockage invalide : ${key}`);
    }
    return path;
  }

  async put(key: string, filePath: string): Promise<void> {
    const dest = this.pathFor(key);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(filePath, dest);
  }

  async download(key: string, destPath: string): Promise<void> {
    await copyFile(this.pathFor(key), destPath);
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private sign(token: string, expires: number): string {
    return createHmac('sha256', this.signingSecret)
      .update(`${token}:${expires}`)
      .digest('base64url');
  }

  signedUrl(key: string, ttlSeconds: number): Promise<string> {
    const token = Buffer.from(key).toString('base64url');
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const signature = this.sign(token, expires);
    return Promise.resolve(
      `${this.publicApiUrl}/api/v1/files/${token}?expires=${expires}&signature=${signature}`,
    );
  }

  /** Vérifie un lien signé ; renvoie la clé du fichier, ou null si invalide ou expiré. */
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
    return Buffer.from(token, 'base64url').toString();
  }
}

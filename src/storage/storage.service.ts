import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { LocalStorageDriver } from './local-storage.driver';
import { S3StorageDriver } from './s3-storage.driver';
import { StorageDriver } from './storage-driver';

/** Point d'entrée unique du stockage ; le mode est choisi par STORAGE_DRIVER. */
@Injectable()
export class StorageService implements StorageDriver {
  readonly driver: StorageDriver;
  private readonly ttlSeconds: number;

  constructor(config: ConfigService<Env, true>) {
    this.ttlSeconds = config.get('MEDIA_URL_TTL_MINUTES', { infer: true }) * 60;
    if (config.get('STORAGE_DRIVER', { infer: true }) === 's3') {
      this.driver = new S3StorageDriver(config.getOrThrow('S3_BUCKET'), {
        region: config.get('S3_REGION', { infer: true }),
        endpoint: config.get('S3_ENDPOINT', { infer: true }) || undefined,
        accessKeyId: config.getOrThrow('S3_ACCESS_KEY_ID'),
        secretAccessKey: config.getOrThrow('S3_SECRET_ACCESS_KEY'),
        keyPrefix: config.get('S3_KEY_PREFIX', { infer: true }),
      });
    } else {
      this.driver = new LocalStorageDriver(
        config.get('STORAGE_LOCAL_PATH', { infer: true }),
        config.getOrThrow('STORAGE_SIGNING_SECRET'),
        config.get('PUBLIC_API_URL', { infer: true }),
      );
    }
  }

  put(
    key: string,
    filePath: string,
    contentType: string,
    cacheControl?: string,
  ) {
    return this.driver.put(key, filePath, contentType, cacheControl);
  }

  readText(key: string) {
    return this.driver.readText(key);
  }

  download(key: string, destPath: string) {
    return this.driver.download(key, destPath);
  }

  /**
   * Lien de lecture temporaire (durée : MEDIA_URL_TTL_MINUTES par défaut).
   * Sans fenêtre donnée, le lien reste le même pendant un sixième de sa durée (1 h au plus) :
   * les navigateurs et les apps gardent alors les images en cache au lieu de les
   * retélécharger à chaque réponse, et les réponses identiques gardent le même ETag.
   * Le lien reste toujours valable au moins 5/6 de sa durée.
   */
  signedUrl(
    key: string,
    ttlSeconds = this.ttlSeconds,
    stableWindowSeconds = defaultStableWindow(ttlSeconds),
  ) {
    return this.driver.signedUrl(key, ttlSeconds, stableWindowSeconds);
  }

  deletePrefix(prefix: string) {
    return this.driver.deletePrefix(prefix);
  }

  delete(key: string) {
    return this.driver.delete(key);
  }
}

/** Fenêtre de stabilité par défaut d'un lien : ttl / 6, entre 1 min et 1 h (aucune sous 1 min). */
export function defaultStableWindow(ttlSeconds: number): number | undefined {
  const window = Math.min(3600, Math.floor(ttlSeconds / 6));
  return window >= 60 ? window : undefined;
}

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

  /** Lien de lecture temporaire (durée : MEDIA_URL_TTL_MINUTES par défaut). */
  signedUrl(
    key: string,
    ttlSeconds = this.ttlSeconds,
    stableWindowSeconds?: number,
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

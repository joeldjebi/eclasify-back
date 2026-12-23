import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StorageDriver } from './storage-driver';

/** Stockage S3 : AWS S3, Cloudflare R2 ou MinIO (bucket privé, liens présignés). */
export class S3StorageDriver implements StorageDriver {
  private readonly client: S3Client;
  private readonly prefix: string;

  constructor(
    private readonly bucket: string,
    options: {
      region: string;
      endpoint?: string;
      accessKeyId: string;
      secretAccessKey: string;
      /** Dossier racine dans le bucket, ex : "eclesify" (bucket partagé) */
      keyPrefix?: string;
    },
  ) {
    this.prefix = options.keyPrefix
      ? `${options.keyPrefix.replace(/\/+$/, '')}/`
      : '';
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: Boolean(options.endpoint), // requis par MinIO
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async put(
    key: string,
    filePath: string,
    contentType: string,
    cacheControl?: string,
  ): Promise<void> {
    const { size } = await stat(filePath);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.prefix + key,
        Body: createReadStream(filePath),
        ContentType: contentType,
        CacheControl: cacheControl,
        ContentLength: size,
      }),
    );
  }

  async download(key: string, destPath: string): Promise<void> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }),
    );
    await pipeline(res.Body as Readable, createWriteStream(destPath));
  }

  async readText(key: string): Promise<string> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }),
    );
    return res.Body!.transformToString('utf-8');
  }

  signedUrl(
    key: string,
    ttlSeconds: number,
    stableWindowSeconds?: number,
  ): Promise<string> {
    // Date de signature arrondie au début de la fenêtre : mêmes URL pendant toute la fenêtre
    const signingDate = stableWindowSeconds
      ? new Date(
          Math.floor(Date.now() / 1000 / stableWindowSeconds) *
            stableWindowSeconds *
            1000,
        )
      : undefined;
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.prefix + key,
        // Lien stable (hors HLS, qui fixe ses propres en-têtes à l'envoi) : le navigateur
        // peut garder le fichier pendant la fenêtre, y compris pour les fichiers déjà stockés
        ...(stableWindowSeconds && !key.includes('/hls/')
          ? { ResponseCacheControl: `private, max-age=${stableWindowSeconds}` }
          : {}),
      }),
      { expiresIn: ttlSeconds, signingDate },
    );
  }

  async deletePrefix(prefix: string): Promise<void> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: this.prefix + prefix,
          ContinuationToken: token,
        }),
      );
      const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: keys, Quiet: true },
          }),
        );
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: this.prefix + key }),
    );
  }
}

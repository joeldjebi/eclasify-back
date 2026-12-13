/**
 * Rattrapage des pochettes (images d'illustration) : miniatures des vidéos déjà
 * traitées et versions carrée / 16:9 des images de couverture déjà envoyées.
 * Fonctionne en stockage local comme sur S3 (Wasabi) ; peut être relancé sans risque.
 *
 * Usage (dans le dossier de l'API) : npm run media:thumbnails
 */
import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Env } from '../src/config/env.validation';
import { PrismaClient } from '../src/generated/prisma/client';
import { backfillCoverThumbnails } from '../src/media/thumbnail-backfill';
import { StorageService } from '../src/storage/storage.service';

/** Valeurs par défaut du .env utiles au stockage (voir src/config/env.validation.ts). */
const DEFAULTS: Record<string, string> = {
  STORAGE_DRIVER: 'local',
  PUBLIC_API_URL: 'http://localhost:3000',
  MEDIA_URL_TTL_MINUTES: '360',
  STORAGE_LOCAL_PATH: './storage',
  S3_REGION: 'auto',
};

function read(key: string): string | undefined {
  const value = process.env[key];
  return value === undefined || value === '' ? DEFAULTS[key] : value;
}

async function main() {
  // Lecture directe du .env, sans démarrer l'API (ni sa reprise des traitements en cours)
  const config = {
    get: (key: string) =>
      key === 'MEDIA_URL_TTL_MINUTES' ? Number(read(key)) : read(key),
    getOrThrow: (key: string) => {
      const value = read(key);
      if (value === undefined) throw new Error(`${key} manquant dans le .env.`);
      return value;
    },
  } as unknown as ConfigService<Env, true>;
  const databaseUrl = read('DATABASE_URL');
  if (!databaseUrl) throw new Error('DATABASE_URL manquant dans le .env.');
  const storage = new StorageService(config);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  try {
    const report = await backfillCoverThumbnails(prisma, storage, (m) =>
      console.log(m),
    );
    console.log(
      `Terminé : ${report.videos} vidéo(s), ${report.images} image(s) de couverture, ${report.failed} échec(s).`,
    );
    if (report.failed > 0) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

/**
 * Rattrapage HLS : convertit en HLS (streaming adaptatif + audio léger + fichier hors-ligne) les
 * audios et vidéos déjà prêts qui ne le sont pas encore, UN par un, en priorité basse (nice).
 *
 * - Reprenable : l'état est dans la base ; après une interruption (Ctrl+C, redémarrage du serveur),
 *   relancez la commande, elle repart des médias restants.
 * - Une seule conversion à la fois sur la machine, même si l'API en lance une (verrou de fichier).
 * - Les fichiers MP4 / m4a existants ne sont pas modifiés. Aucun reset de base.
 * - Fonctionne en stockage local comme sur S3 (Wasabi).
 *
 * Usage (dans le dossier de l'API, sur le serveur) :
 *   npm run media:hls                       tous les médias restants, les plus récents d'abord
 *   npm run media:hls -- --limit 5          seulement 5 médias (essai)
 *   npm run media:hls -- --id <uuid>        un média précis
 *   npm run media:hls -- --retry-failed     retente aussi ceux qui avaient échoué
 *   npm run media:hls -- --dry-run          liste ce qui serait converti, sans rien faire
 *   nohup npm run media:hls > hls-backfill.log 2>&1 &    en tâche de fond
 */
import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Env } from '../src/config/env.validation';
import { PrismaClient } from '../src/generated/prisma/client';
import { withConversionLock } from '../src/media/hls/conversion-lock';
import { backfillHls } from '../src/media/hls/hls-backfill';
import { HlsConverter } from '../src/media/hls/hls-encoder';
import { StorageService } from '../src/storage/storage.service';

/** Valeurs par défaut du .env utiles au stockage et au HLS (voir src/config/env.validation.ts). */
const DEFAULTS: Record<string, string> = {
  STORAGE_DRIVER: 'local',
  PUBLIC_API_URL: 'http://localhost:3000',
  MEDIA_URL_TTL_MINUTES: '360',
  STORAGE_LOCAL_PATH: './storage',
  S3_REGION: 'auto',
  HLS_LIGHT_AUDIO_CODEC: 'auto',
  FFMPEG_THREADS: '2',
};

function read(key: string): string | undefined {
  const value = process.env[key];
  return value === undefined || value === '' ? DEFAULTS[key] : value;
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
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
  const converter = new HlsConverter(prisma, storage, {
    lightAudioCodec: read('HLS_LIGHT_AUDIO_CODEC') as
      'auto' | 'he-aac' | 'aac-lc',
    threads: Number(read('FFMPEG_THREADS')),
  });

  const driver = read('STORAGE_DRIVER');
  console.log(
    `Stockage : ${driver}${driver === 's3' ? ` (bucket ${read('S3_BUCKET')}, préfixe ${read('S3_KEY_PREFIX') ?? ''})` : ` (${read('STORAGE_LOCAL_PATH')})`}`,
  );

  // Ctrl+C : la conversion en cours se termine, puis on s'arrête proprement
  let stop = false;
  process.on('SIGINT', () => {
    if (stop) process.exit(130);
    stop = true;
    console.log(
      'Arrêt demandé : fin de la conversion en cours… (Ctrl+C encore pour forcer)',
    );
  });

  try {
    if (process.argv.includes('--dry-run')) {
      const todo = await prisma.mediaFile.count({
        where: {
          kind: { in: ['AUDIO', 'VIDEO'] },
          status: 'READY',
          OR: [
            { hlsStatus: null },
            { hlsStatus: { in: ['PENDING', 'PROCESSING'] } },
            ...(process.argv.includes('--retry-failed')
              ? [{ hlsStatus: 'FAILED' as const }]
              : []),
          ],
        },
      });
      console.log(`À convertir : ${todo} média(s). Rien n'a été modifié.`);
      return;
    }
    const id = argValue('--id');
    const limit = Number(argValue('--limit')) || undefined;
    const report = await backfillHls(
      prisma,
      (mediaId) =>
        withConversionLock(
          () => converter.convert(mediaId),
          read('MEDIA_LOCK_PATH'),
        ),
      (m) => console.log(m),
      {
        retryFailed: process.argv.includes('--retry-failed'),
        mediaIds: id ? [id] : undefined,
        limit,
        shouldStop: () => stop,
      },
    );
    console.log(
      `Terminé : ${report.converted} converti(s), ${report.failed} échec(s).${stop ? ' (interrompu : relancez pour continuer)' : ''}`,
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

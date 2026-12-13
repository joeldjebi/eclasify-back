import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MediaKind,
  MediaStatus,
  PrismaClient,
} from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import { createImageVariants, createVideoThumbnails } from './cover-images';

export type BackfillReport = { videos: number; images: number; failed: number };

/**
 * Rattrapage des pochettes pour les fichiers traités avant leur mise en place :
 * - vidéos prêtes sans miniature : la vidéo compressée (video.mp4) est téléchargée,
 *   une image en est extraite puis envoyée dans le stockage ;
 * - images utilisées comme couverture sans versions recadrées : carrée et 16:9.
 * Idempotent : seuls les fichiers sans miniature sont traités ; un échec est
 * signalé puis ignoré (le fichier sera retenté au prochain lancement).
 */
export async function backfillCoverThumbnails(
  prisma: PrismaClient,
  storage: StorageService,
  log: (message: string) => void = () => undefined,
  options: { mediaIds?: string[] } = {},
): Promise<BackfillReport> {
  // Restreindre à quelques fichiers (relance ciblée, tests)
  const only = options.mediaIds ? { id: { in: options.mediaIds } } : {};
  const report: BackfillReport = { videos: 0, images: 0, failed: 0 };
  const failure = (id: string, error: unknown) => {
    report.failed += 1;
    log(
      `Échec pour ${id} : ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`,
    );
  };

  const videos = await prisma.mediaFile.findMany({
    where: {
      ...only,
      kind: MediaKind.VIDEO,
      status: MediaStatus.READY,
      videoPath: { not: null },
      thumbnailPath: null,
    },
    select: {
      id: true,
      originalPath: true,
      videoPath: true,
      durationSec: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  for (const media of videos) {
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-backfill-'));
    try {
      const file = join(dir, 'video.mp4');
      await storage.download(media.videoPath!, file);
      const paths = await createVideoThumbnails(
        storage,
        media.originalPath,
        file,
        media.durationSec ?? 0,
      );
      await prisma.mediaFile.update({ where: { id: media.id }, data: paths });
      report.videos += 1;
      log(`Miniature créée pour la vidéo ${media.id}`);
    } catch (error) {
      failure(media.id, error);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const images = await prisma.mediaFile.findMany({
    where: {
      ...only,
      kind: MediaKind.IMAGE,
      OR: [{ thumbnailPath: null }, { thumbnailSquarePath: null }],
      AND: [
        {
          OR: [{ teachingsCover: { some: {} } }, { seriesCover: { some: {} } }],
        },
      ],
    },
    select: { id: true, originalPath: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const media of images) {
    try {
      const paths = await createImageVariants(storage, media.originalPath);
      await prisma.mediaFile.update({ where: { id: media.id }, data: paths });
      report.images += 1;
      log(`Versions carrée et 16:9 créées pour la couverture ${media.id}`);
    } catch (error) {
      failure(media.id, error);
    }
  }
  return report;
}

import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MediaKind, MediaStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CoverPaths, createVideoThumbnails } from './cover-images';

const run = promisify(execFile);

async function probeDuration(path: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  return Number(stdout.trim());
}

/** Durée de la piste image seule (les autres pistes peuvent annoncer une durée fausse). */
async function probeVideoStreamDuration(path: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  const value = Number(stdout.trim().split('\n')[0]);
  return Number.isFinite(value) && value > 0 ? value : probeDuration(path);
}

async function hasAudioTrack(path: string): Promise<boolean> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a',
    '-show_entries',
    'stream=index',
    '-of',
    'csv=p=0',
    path,
  ]);
  return stdout.trim().length > 0;
}

/**
 * Traitement des audios et vidéos en arrière-plan : durée (ffprobe), audio compressé
 * pour l'écoute mobile (mono AAC 64 kbps) et, pour une vidéo, MP4 480p (H.264).
 * File simple en mémoire, un fichier à la fois ; à remplacer par BullMQ + Redis.
 */
@Injectable()
export class MediaProcessorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MediaProcessorService.name);
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Au démarrage, reprend les audios et vidéos dont le traitement a été interrompu (miniature comprise). */
  async onApplicationBootstrap() {
    const pending = await this.prisma.mediaFile.findMany({
      where: {
        kind: { in: [MediaKind.AUDIO, MediaKind.VIDEO] },
        status: MediaStatus.PROCESSING,
      },
      select: { id: true },
    });
    pending.forEach(({ id }) => this.enqueue(id));
  }

  enqueue(mediaId: string): void {
    this.queue = this.queue.then(() => this.process(mediaId));
  }

  /** Attend la fin des traitements en cours (utile aux tests). */
  whenIdle(): Promise<void> {
    return this.queue;
  }

  /**
   * Miniatures d'une vidéo (16:9 et carrée), tirées de la source en pleine qualité.
   * Un échec n'empêche pas la publication : l'app retombe sur le logo ou la couverture générée.
   */
  private async videoThumbnails(
    mediaId: string,
    originalPath: string,
    videoFile: string,
    durationSec: number,
  ): Promise<CoverPaths | null> {
    try {
      return await createVideoThumbnails(
        this.storage,
        originalPath,
        videoFile,
        durationSec,
      );
    } catch (error) {
      this.logger.warn(
        `Miniature de la vidéo ${mediaId} non créée : ${
          error instanceof Error ? error.message.slice(0, 300) : String(error)
        }`,
      );
      return null;
    }
  }

  private async process(mediaId: string): Promise<void> {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
    });
    if (!media || media.status !== MediaStatus.PROCESSING) return;
    const isVideo = media.kind === MediaKind.VIDEO;

    const dir = await mkdtemp(join(tmpdir(), 'eclesify-media-'));
    try {
      const input = join(dir, 'input');
      await this.storage.download(media.originalPath, input);

      let duration = await probeDuration(input);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error('Fichier illisible.');
      }
      const base = media.originalPath.replace(/original[^/]*$/, '');

      // Piste audio (écoute, audio seul, écran verrouillé) : mono AAC 64 kbps
      let streamPath: string | null = null;
      if (!isVideo || (await hasAudioTrack(input))) {
        const audioOut = join(dir, 'stream.m4a');
        await run('ffmpeg', [
          '-y',
          '-v',
          'error',
          '-i',
          input,
          '-vn',
          '-ac',
          '1',
          '-c:a',
          'aac',
          '-b:a',
          '64k',
          '-movflags',
          '+faststart',
          audioOut,
        ]);
        streamPath = `${base}stream.m4a`;
        await this.storage.put(streamPath, audioOut, 'audio/mp4');
      }

      // Vidéo : MP4 H.264, 480 lignes au plus, lecture progressive
      let videoPath: string | null = null;
      if (isVideo) {
        const videoOut = join(dir, 'video.mp4');
        await run(
          'ffmpeg',
          [
            '-y',
            '-v',
            'error',
            '-i',
            input,
            // Seulement l'image et le son : les pistes de données (timecode…) faussent la durée
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-dn',
            // Pas de piste timecode (tmcd) recopiée depuis la source (ffmpeg 4.4)
            '-map_metadata',
            '-1',
            '-write_tmcd',
            '0',
            '-vf',
            "scale=-2:'min(480,ih)'",
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '28',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '96k',
            '-movflags',
            '+faststart',
            videoOut,
          ],
          { maxBuffer: 10 * 1024 * 1024 },
        );
        // Durée réelle de la vidéo convertie (la source peut annoncer une durée fausse)
        const outDuration = await probeVideoStreamDuration(videoOut);
        if (Number.isFinite(outDuration) && outDuration > 0) {
          duration = outDuration;
        }
        videoPath = `${base}video.mp4`;
        await this.storage.put(videoPath, videoOut, 'video/mp4');
      }

      // Vidéo : image d'illustration extraite automatiquement (pochette de secours)
      let thumbnails: CoverPaths | null = null;
      if (isVideo) {
        thumbnails = await this.videoThumbnails(
          mediaId,
          media.originalPath,
          input,
          duration,
        );
      }

      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: {
          status: MediaStatus.READY,
          durationSec: Math.round(duration),
          streamPath,
          videoPath,
          ...(thumbnails ?? {}),
          error: null,
        },
      });
      this.logger.log(
        `${isVideo ? 'Vidéo' : 'Audio'} prêt : ${mediaId} (${Math.round(duration)} s)`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message.slice(0, 500)
          : 'Erreur inconnue';
      this.logger.error(`Échec du traitement de ${mediaId} : ${message}`);
      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: {
          status: MediaStatus.FAILED,
          error: 'Fichier illisible ou corrompu.',
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Env } from '../config/env.validation';
import { HlsStatus, MediaKind, MediaStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CoverPaths, createVideoThumbnails } from './cover-images';
import { ConversionQueue } from './hls/conversion-queue';
import { runLowPriority } from './hls/ffmpeg-runner';
import { backfillHls } from './hls/hls-backfill';
import { HlsConverter } from './hls/hls-encoder';
import {
  assertWithinMaxDuration,
  MAX_DURATION_ERROR,
  MaxDurationExceededError,
} from './media-rules';
import { probeDurationSec } from './probe';

/** ffprobe et ffmpeg passent par runLowPriority : priorité basse (serveur partagé). */
const run = (bin: 'ffmpeg' | 'ffprobe', args: string[]) =>
  runLowPriority(bin, args);

const probeDuration = probeDurationSec;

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
 * pour l'écoute mobile (mono AAC 64 kbps), pour une vidéo MP4 480p (H.264), puis le HLS
 * (streaming adaptatif, voir hls/hls-encoder.ts). Le message est lisible (et publiable) dès les
 * MP4 / m4a prêts ; le HLS suit. File en mémoire, une conversion à la fois (verrou de fichier
 * partagé avec le script de rattrapage) ; à remplacer par BullMQ + Redis.
 */
@Injectable()
export class MediaProcessorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MediaProcessorService.name);
  private readonly queue: ConversionQueue;
  private readonly hls: HlsConverter;
  /** HLS_ENABLED : préparer le HLS des nouveaux envois (et reprendre les conversions interrompues) */
  hlsEnabled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: ConfigService<Env, true>,
  ) {
    this.queue = new ConversionQueue(
      config.get('MEDIA_LOCK_PATH', { infer: true }),
    );
    this.hlsEnabled = config.get('HLS_ENABLED', { infer: true });
    this.hls = new HlsConverter(prisma, storage, {
      lightAudioCodec: config.get('HLS_LIGHT_AUDIO_CODEC', { infer: true }),
      threads: config.get('FFMPEG_THREADS', { infer: true }),
    });
  }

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

    if (!this.hlsEnabled) return;

    // HLS interrompu (redémarrage pendant une conversion) : repris en priorité basse
    const interrupted = await this.prisma.mediaFile.findMany({
      where: {
        kind: { in: [MediaKind.AUDIO, MediaKind.VIDEO] },
        status: MediaStatus.READY,
        hlsStatus: { in: [HlsStatus.PENDING, HlsStatus.PROCESSING] },
      },
      select: { id: true },
    });
    interrupted.forEach(({ id }) => void this.enqueueHls(id));

    // Rattrapage des anciens messages, en tâche de fond (désactivé par défaut)
    if (this.config.get('HLS_BACKFILL_ON_BOOT', { infer: true })) {
      void this.backfill();
    }
  }

  enqueue(mediaId: string): void {
    void this.queue.add(() => this.process(mediaId), 'high');
  }

  /** Conversion HLS d'un média déjà prêt (priorité basse, après les nouveaux envois). */
  enqueueHls(mediaId: string): Promise<void> {
    return this.queue.add(() => this.hls.convert(mediaId), 'low');
  }

  /** Convertit en HLS tous les médias prêts qui ne le sont pas encore, un par un. */
  async backfill(options: { retryFailed?: boolean } = {}) {
    this.logger.log('Rattrapage HLS : démarrage.');
    const report = await backfillHls(
      this.prisma,
      (id) => this.enqueueHls(id),
      (m) => this.logger.log(m),
      options,
    ).catch((error: unknown) => {
      this.logger.error(
        `Rattrapage HLS interrompu : ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    if (report) {
      this.logger.log(
        `Rattrapage HLS terminé : ${report.converted} converti(s), ${report.failed} échec(s).`,
      );
    }
    return report;
  }

  /** Attend la fin des traitements en cours (utile aux tests). */
  whenIdle(): Promise<void> {
    return this.queue.whenIdle();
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
    if (!media) return;
    if (media.status !== MediaStatus.PROCESSING) {
      // Déjà traité (par un autre processus) mais HLS encore à faire : on le prépare
      if (
        this.hlsEnabled &&
        media.status === MediaStatus.READY &&
        media.hlsStatus === HlsStatus.PENDING
      ) {
        await this.hls.convert(mediaId);
      }
      return;
    }
    const isVideo = media.kind === MediaKind.VIDEO;

    const dir = await mkdtemp(join(tmpdir(), 'eclesify-media-'));
    try {
      const input = join(dir, 'input');
      await this.storage.download(media.originalPath, input);

      let duration = await probeDuration(input);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error('Fichier illisible.');
      }
      // Audio : durée contrôlée avant la conversion ; vidéo : après (la durée est re-mesurée)
      if (!isVideo) assertWithinMaxDuration(duration, media.maxDurationSec);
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
        await run('ffmpeg', [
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
          // Vidéo de témoignage (verticale) : 1280 lignes au plus ; prédication : 480 lignes
          media.forTestimony
            ? "scale=-2:'min(1280,ih)'"
            : "scale=-2:'min(480,ih)'",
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
        ]);
        // Durée réelle de la vidéo convertie (la source peut annoncer une durée fausse)
        const outDuration = await probeVideoStreamDuration(videoOut);
        if (Number.isFinite(outDuration) && outDuration > 0) {
          duration = outDuration;
        }
        videoPath = `${base}video.mp4`;
        // Durée maximale (envois des serviteurs de Dieu) : contrôlée sur la durée réelle, avant tout stockage
        assertWithinMaxDuration(duration, media.maxDurationSec);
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
          // Lisible en MP4 / m4a dès maintenant ; le HLS suit (« Optimisation en cours »)
          ...(this.hlsEnabled && !media.forTestimony && !media.forDubbing
            ? { hlsStatus: HlsStatus.PENDING, hlsError: null }
            : {}),
        },
      });
      this.logger.log(
        `${isVideo ? 'Vidéo' : 'Audio'} prêt : ${mediaId} (${Math.round(duration)} s)`,
      );
      // HLS avec la même source (pas de nouveau téléchargement) ; un échec n'affecte pas le média
      if (this.hlsEnabled && !media.forTestimony && !media.forDubbing)
        await this.hls
          .convert(mediaId, { inputPath: input, force: true })
          .catch((error: unknown) =>
            this.logger.error(
              `HLS de ${mediaId} : ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message.slice(0, 500)
          : 'Erreur inconnue';
      this.logger.error(`Échec du traitement de ${mediaId} : ${message}`);
      // Durée trop longue : le fichier d'origine et ses conversions partielles ne servent plus à rien
      if (error instanceof MaxDurationExceededError) {
        await this.storage
          .deletePrefix(media.originalPath.replace(/original[^/]*$/, ''))
          .catch(() => undefined);
      }
      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: {
          status: MediaStatus.FAILED,
          error:
            error instanceof MaxDurationExceededError
              ? MAX_DURATION_ERROR
              : 'Fichier illisible ou corrompu.',
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

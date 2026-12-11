import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MediaKind, MediaStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const run = promisify(execFile);

/**
 * Traitement des audios en arrière-plan : durée (ffprobe) et version compressée
 * pour l'écoute mobile (ffmpeg : mono, AAC 64 kbps, lecture progressive).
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

  /** Au démarrage, reprend les audios dont le traitement a été interrompu. */
  async onApplicationBootstrap() {
    const pending = await this.prisma.mediaFile.findMany({
      where: { kind: MediaKind.AUDIO, status: MediaStatus.PROCESSING },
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

  private async process(mediaId: string): Promise<void> {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
    });
    if (!media || media.status !== MediaStatus.PROCESSING) return;

    const dir = await mkdtemp(join(tmpdir(), 'eclesify-media-'));
    try {
      const input = join(dir, 'input');
      const output = join(dir, 'stream.m4a');
      await this.storage.download(media.originalPath, input);

      const probe = await run('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        input,
      ]);
      const duration = Math.round(Number(probe.stdout.trim()));
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error('Fichier audio illisible.');
      }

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
        output,
      ]);

      const streamPath = media.originalPath.replace(
        /original[^/]*$/,
        'stream.m4a',
      );
      await this.storage.put(streamPath, output, 'audio/mp4');
      const { size } = await stat(output);

      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: {
          status: MediaStatus.READY,
          durationSec: duration,
          streamPath,
          error: null,
        },
      });
      this.logger.log(
        `Audio prêt : ${mediaId} (${duration} s, ${Math.round(size / 1024)} Ko)`,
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
          error: 'Fichier audio illisible ou corrompu.',
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

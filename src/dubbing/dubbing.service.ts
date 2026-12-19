import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { toEnglish } from '../common/errors/friendly-messages';
import { currentLanguage } from '../common/i18n/request-language';
import { Env, NodeEnv } from '../config/env.validation';
import {
  DubStatus,
  HlsStatus,
  MediaKind,
  MediaStatus,
  Prisma,
} from '../generated/prisma/client';
import { StoredVariant } from '../media/hls/hls-encoder';
import { HlsPlaylistService } from '../media/hls/hls-playlist.service';
import { PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { isManager } from '../teachings/teaching-access';
import { deleteDubSourceMedia } from './dub-cleanup';
import { DubbingError } from './dubbing-error';
import { DUBBING_ENGINE, DubbingEngine } from './dubbing-engine';
import {
  checkDubDuration,
  DubLanguage,
  dubOriginalLanguage,
  isDubLanguage,
  SilentVariant,
} from './dubbing-rules';

const TICK_MS = 30_000;
export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60_000;

/** Langue de l'URL : fr ou en, sinon 404. */
export function parseDubLanguage(lang: string): DubLanguage {
  if (!isDubLanguage(lang)) {
    throw new NotFoundException('Cette langue de doublage n’existe pas.');
  }
  return lang;
}

/**
 * Doublage humain : l'église fournit une piste audio (voix de l'interprète) dans l'autre langue du
 * message. File de tâches persistée dans DubTrack (une à la fois, reprise après redémarrage),
 * calage et normalisation de la voix, encodage HLS audio, gestion par l'église.
 */
@Injectable()
export class DubbingService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DubbingService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: AccessService,
    private readonly hls: HlsPlaylistService,
    private readonly config: ConfigService<Env, true>,
    @Inject(DUBBING_ENGINE) private readonly engine: DubbingEngine,
  ) {}

  /** Fonction active : DUBBING_ENABLED et ffmpeg présent. */
  async enabled(): Promise<boolean> {
    return (
      this.config.get('DUBBING_ENABLED', { infer: true }) &&
      (await this.engine.isAvailable())
    );
  }

  async onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appels directs de runPending)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    if (!(await this.enabled())) {
      this.logger.warn(
        'Doublage désactivé (DUBBING_ENABLED ou ffmpeg absent).',
      );
      return;
    }
    // Les pistes en cours restent PROCESSING : la boucle les reprend toutes (reprise après redémarrage)
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    try {
      await this.runPending();
    } catch (error) {
      this.logger.warn(`Doublage : cycle reporté (${String(error)}).`);
    }
  }

  // ── File de tâches ──

  /** Traite les pistes échues, une par une (le verrou de conversion garde aussi le HLS en file). */
  runPending(): Promise<void> {
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async loop() {
    if (!(await this.enabled())) return;
    for (;;) {
      const job = await this.prisma.dubTrack.findFirst({
        where: { status: DubStatus.PROCESSING, runAfter: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (!job) return;
      await this.processTrack(job.id);
    }
  }

  private async processTrack(trackId: string) {
    const track = await this.prisma.dubTrack.findUnique({
      where: { id: trackId },
      include: {
        sourceMedia: { select: { originalPath: true } },
        media: {
          select: {
            id: true,
            kind: true,
            status: true,
            hlsStatus: true,
            hlsPrefix: true,
            hlsVariants: true,
            silentVariants: true,
          },
        },
      },
    });
    if (!track || track.status !== DubStatus.PROCESSING) return;
    const version = track.version + 1;
    await this.prisma.dubTrack.update({
      where: { id: trackId },
      data: {
        attempts: { increment: 1 },
        startedAt: new Date(),
        error: null,
      },
    });
    try {
      const { media } = track;
      if (
        media.status !== MediaStatus.READY ||
        media.hlsStatus !== HlsStatus.READY ||
        !media.hlsPrefix
      ) {
        throw new DubbingError(
          'Le message n’est plus prêt pour le doublage.',
          false,
        );
      }
      if (!track.sourceMedia) {
        throw new DubbingError(
          'L’enregistrement de la voix n’est plus disponible.',
          false,
        );
      }
      const result = await this.engine.render({
        language: track.language,
        version,
        offsetMs: track.offsetMs,
        sourceKey: track.sourceMedia.originalPath,
        media: {
          id: media.id,
          kind: media.kind,
          hlsPrefix: media.hlsPrefix,
          hlsVariants: (media.hlsVariants as StoredVariant[] | null) ?? [],
          silentVariants: media.silentVariants as SilentVariant[] | null,
        },
      });
      const previousPrefix = track.storagePrefix;
      await this.prisma.$transaction([
        ...(result.newSilentVariants
          ? [
              this.prisma.mediaFile.update({
                where: { id: media.id },
                data: {
                  silentVariants:
                    result.newSilentVariants as unknown as Prisma.InputJsonValue,
                },
              }),
            ]
          : []),
        this.prisma.dubTrack.update({
          where: { id: trackId },
          data: {
            status: DubStatus.READY,
            error: null,
            version,
            storagePrefix: result.prefix,
            variants: result.variants as unknown as Prisma.InputJsonValue,
            sizeBytes: BigInt(result.sizeBytes),
            downloadPath: result.download?.key ?? null,
            downloadSizeBytes: result.download
              ? BigInt(result.download.size)
              : null,
            finishedAt: new Date(),
          },
        }),
      ]);
      // Ancienne version : fichiers supprimés une fois la nouvelle en place
      if (previousPrefix && previousPrefix !== result.prefix) {
        await this.storage
          .deletePrefix(previousPrefix)
          .catch((error: unknown) => this.warnDelete(previousPrefix, error));
      }
    } catch (error) {
      await this.fail(trackId, error);
    }
  }

  private warnDelete(key: string, error: unknown) {
    this.logger.warn(
      `Fichiers de doublage non supprimés (${key}) : ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  private async fail(trackId: string, error: unknown) {
    const known = error instanceof DubbingError;
    if (!known) this.logger.error(`Doublage ${trackId} : ${String(error)}`);
    const message = known
      ? error.message
      : 'Le traitement de la piste a échoué. Réessayez plus tard.';
    const track = await this.prisma.dubTrack.findUnique({
      where: { id: trackId },
    });
    if (!track) return; // supprimée entre-temps
    const retry = (!known || error.retryable) && track.attempts < MAX_ATTEMPTS;
    await this.prisma.dubTrack.update({
      where: { id: trackId },
      data: {
        status: retry ? DubStatus.PROCESSING : DubStatus.FAILED,
        error: message.slice(0, 500),
        runAfter: retry
          ? new Date(Date.now() + RETRY_DELAY_MS * track.attempts)
          : track.runAfter,
        finishedAt: retry ? null : new Date(),
      },
    });
  }

  // ── API de l'église ──

  /** Lecture : tout rôle de la branche. Écriture : prédicateur du message ou responsable. */
  private async loadTeaching(
    userId: string,
    teachingId: string,
    write: boolean,
  ) {
    const teaching = await this.prisma.teaching.findUnique({
      where: { id: teachingId },
      select: {
        id: true,
        branchId: true,
        preacherId: true,
        language: true,
        branch: { select: { organizationId: true } },
        media: {
          select: {
            id: true,
            kind: true,
            status: true,
            durationSec: true,
            forTestimony: true,
            hlsStatus: true,
          },
        },
      },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    const roles = await this.access.assertBranchRole(
      userId,
      teaching.branchId,
      write ? PUBLISHER_ROLES : ALL_ROLES,
    );
    if (write && !isManager(roles) && teaching.preacherId !== userId) {
      throw new ForbiddenException(
        'Seul le prédicateur ou un responsable de la branche peut modifier cet enseignement.',
      );
    }
    return teaching;
  }

  private async mediaOf(userId: string, teachingId: string, write: boolean) {
    const teaching = await this.loadTeaching(userId, teachingId, write);
    if (!teaching.media || teaching.media.forTestimony) {
      throw new NotFoundException(
        'Cet enseignement n’a pas de fichier audio ou vidéo.',
      );
    }
    return { teaching, media: teaching.media };
  }

  private present(
    track: {
      language: string;
      source: string;
      status: DubStatus;
      error: string | null;
      published: boolean;
      durationSec: number | null;
      offsetMs: number;
      updatedAt: Date;
    },
    mediaId: string,
    isVideo: boolean,
  ) {
    return {
      language: track.language,
      source: track.source,
      status: track.status,
      error:
        track.status === DubStatus.READY || !track.error
          ? null
          : currentLanguage() === 'en'
            ? toEnglish(400, track.error)
            : track.error,
      published: track.published,
      durationSec:
        track.durationSec === null
          ? null
          : Math.round(track.durationSec * 10) / 10,
      offsetMs: track.offsetMs,
      // Lecture de contrôle (même non publiée) : master doublé avec un jeton d'aperçu
      previewUrl:
        track.status === DubStatus.READY
          ? this.hls.dubUrl(
              mediaId,
              track.language,
              isVideo ? 'video' : 'audio',
              true,
            )
          : null,
      updatedAt: track.updatedAt,
    };
  }

  async overview(userId: string, teachingId: string) {
    const { teaching, media } = await this.mediaOf(userId, teachingId, false);
    const tracks = await this.prisma.dubTrack.findMany({
      where: { mediaId: media.id },
      orderBy: { language: 'asc' },
    });
    return {
      enabled: await this.enabled(),
      originalLanguage: dubOriginalLanguage(teaching.language) ?? 'fr',
      mediaDurationSec: media.durationSec,
      tracks: tracks.map((t) =>
        this.present(t, media.id, media.kind === MediaKind.VIDEO),
      ),
    };
  }

  private async track(mediaId: string, language: DubLanguage) {
    const track = await this.prisma.dubTrack.findUnique({
      where: { mediaId_language: { mediaId, language } },
    });
    if (!track) {
      throw new NotFoundException('Cette piste doublée n’existe pas.');
    }
    return track;
  }

  private inProgress() {
    return new ConflictException(
      'Cette piste est en cours de traitement : réessayez dans quelques minutes.',
    );
  }

  /** Rattache le fichier audio envoyé par l'église à la langue ; remplace la piste existante. */
  async put(
    userId: string,
    teachingId: string,
    language: DubLanguage,
    sourceMediaId: string,
    offsetMs: number,
  ) {
    const { teaching, media } = await this.mediaOf(userId, teachingId, true);
    if (!(await this.enabled())) {
      throw new ServiceUnavailableException(
        'Le doublage n’est pas disponible pour le moment.',
      );
    }
    const original = dubOriginalLanguage(teaching.language);
    if (!original) {
      throw new BadRequestException(
        'Le doublage ne gère que les messages en français ou en anglais.',
      );
    }
    if (language === original) {
      throw new BadRequestException(
        'Le doublage doit être dans l’autre langue du message.',
      );
    }
    if (
      media.status !== MediaStatus.READY ||
      media.hlsStatus !== HlsStatus.READY ||
      (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
    ) {
      throw new BadRequestException(
        'Le message est encore en cours d’optimisation : réessayez dans quelques minutes.',
      );
    }
    const source = await this.prisma.mediaFile.findFirst({
      where: {
        id: sourceMediaId,
        forDubbing: true,
        organizationId: teaching.branch.organizationId,
      },
      select: { id: true, status: true, durationSec: true },
    });
    if (!source) {
      throw new BadRequestException(
        'Enregistrement introuvable : envoyez d’abord le fichier audio du doublage.',
      );
    }
    if (source.status === MediaStatus.FAILED) {
      throw new BadRequestException(
        'Cet enregistrement est illisible : envoyez un autre fichier audio.',
      );
    }
    if (source.status !== MediaStatus.READY || !source.durationSec) {
      throw new BadRequestException(
        'L’enregistrement est encore en cours de traitement : réessayez dans quelques secondes.',
      );
    }
    if (!media.durationSec) {
      throw new BadRequestException(
        'La durée du message est inconnue : le doublage est impossible.',
      );
    }
    const check = checkDubDuration(source.durationSec, media.durationSec);
    if (!check.ok) throw new BadRequestException(check.message);

    const taken = await this.prisma.dubTrack.findFirst({
      where: {
        sourceMediaId: source.id,
        NOT: { mediaId: media.id, language },
      },
      select: { id: true },
    });
    if (taken) {
      throw new BadRequestException(
        'Cet enregistrement sert déjà à une autre piste.',
      );
    }

    const existing = await this.prisma.dubTrack.findUnique({
      where: { mediaId_language: { mediaId: media.id, language } },
    });
    if (existing?.status === DubStatus.PROCESSING) throw this.inProgress();
    const data = {
      sourceMediaId: source.id,
      status: DubStatus.PROCESSING,
      error: null,
      // Publiée dès qu'elle est prête : l'église l'a envoyée volontairement
      published: true,
      offsetMs,
      durationSec: source.durationSec,
      attempts: 0,
      runAfter: new Date(),
      startedAt: null,
      finishedAt: null,
    };
    if (existing) {
      // Concurrence : le statut ne doit pas avoir changé entre la lecture et l'écriture
      const { count } = await this.prisma.dubTrack.updateMany({
        where: { id: existing.id, status: { not: DubStatus.PROCESSING } },
        data,
      });
      if (count === 0) throw this.inProgress();
      if (existing.sourceMediaId && existing.sourceMediaId !== source.id) {
        await this.deleteSourceMedia(existing.sourceMediaId);
      }
    } else {
      try {
        await this.prisma.dubTrack.create({
          data: { mediaId: media.id, language, ...data },
        });
      } catch {
        throw this.inProgress(); // créée en même temps
      }
    }
    void this.runPending().catch(() => undefined);
    return this.overview(userId, teachingId);
  }

  /** Nouveau décalage : la piste est retraitée à partir de l'enregistrement. */
  async setOffset(
    userId: string,
    teachingId: string,
    language: DubLanguage,
    offsetMs: number,
  ) {
    const { media } = await this.mediaOf(userId, teachingId, true);
    const track = await this.track(media.id, language);
    if (track.status === DubStatus.PROCESSING) throw this.inProgress();
    if (!track.sourceMediaId) {
      throw new BadRequestException(
        'L’enregistrement n’est plus disponible : envoyez-le de nouveau.',
      );
    }
    if (!(await this.enabled())) {
      throw new ServiceUnavailableException(
        'Le doublage n’est pas disponible pour le moment.',
      );
    }
    const { count } = await this.prisma.dubTrack.updateMany({
      where: { id: track.id, status: { not: DubStatus.PROCESSING } },
      data: {
        offsetMs,
        status: DubStatus.PROCESSING,
        error: null,
        attempts: 0,
        runAfter: new Date(),
        startedAt: null,
        finishedAt: null,
      },
    });
    if (count === 0) throw this.inProgress();
    void this.runPending().catch(() => undefined);
    return this.overview(userId, teachingId);
  }

  async setPublished(
    userId: string,
    teachingId: string,
    language: DubLanguage,
    published: boolean,
  ) {
    const { media } = await this.mediaOf(userId, teachingId, true);
    const track = await this.track(media.id, language);
    if (track.status === DubStatus.PROCESSING) throw this.inProgress();
    if (published && track.status !== DubStatus.READY) {
      throw new BadRequestException(
        'Cette piste n’est pas prête : relancez son traitement avant de la publier.',
      );
    }
    await this.prisma.dubTrack.update({
      where: { id: track.id },
      data: { published },
    });
    return this.overview(userId, teachingId);
  }

  /** Supprime la piste, ses fichiers et l'enregistrement fourni ; les images sans son partent avec la dernière piste. */
  async remove(userId: string, teachingId: string, language: DubLanguage) {
    const { media } = await this.mediaOf(userId, teachingId, true);
    const track = await this.track(media.id, language);
    if (track.status === DubStatus.PROCESSING) throw this.inProgress();
    await this.prisma.dubTrack.delete({ where: { id: track.id } });
    if (track.storagePrefix) {
      await this.storage
        .deletePrefix(track.storagePrefix)
        .catch((error: unknown) =>
          this.warnDelete(track.storagePrefix!, error),
        );
    }
    if (track.sourceMediaId) await this.deleteSourceMedia(track.sourceMediaId);
    const remaining = await this.prisma.dubTrack.count({
      where: { mediaId: media.id },
    });
    if (remaining === 0) await this.dropSilentVariants(media.id);
    return this.overview(userId, teachingId);
  }

  /** Plus aucune piste : les variantes vidéo sans son (≈ 90 % du poids du HLS vidéo) sont supprimées. */
  private async dropSilentVariants(mediaId: string) {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: { hlsPrefix: true, silentVariants: true },
    });
    if (!media?.silentVariants) return;
    await this.prisma.mediaFile.update({
      where: { id: mediaId },
      data: { silentVariants: Prisma.DbNull },
    });
    if (media.hlsPrefix) {
      await this.storage
        .deletePrefix(`${media.hlsPrefix}silent/`)
        .catch((error: unknown) => this.warnDelete(media.hlsPrefix!, error));
    }
  }

  /** Enregistrement fourni par l'église : ligne et fichiers supprimés. */
  private async deleteSourceMedia(mediaId: string) {
    await deleteDubSourceMedia(this.prisma, this.storage, [mediaId]).catch(
      (error: unknown) => this.warnDelete(mediaId, error),
    );
  }
}

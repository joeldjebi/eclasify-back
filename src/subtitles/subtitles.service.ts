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
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { toEnglish } from '../common/errors/friendly-messages';
import { currentLanguage } from '../common/i18n/request-language';
import { Env, NodeEnv } from '../config/env.validation';
import {
  MediaKind,
  MediaStatus,
  Prisma,
  SubtitleJobStatus,
  SubtitleSource,
} from '../generated/prisma/client';
import { PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { visibleTeaching } from '../teachings/catalog.service';
import { isManager } from '../teachings/teaching-access';
import { SubtitleError } from './subtitle-error';
import {
  Cue,
  isSubtitleLanguage,
  otherLanguage,
  spokenLanguage,
  SubtitleLanguage,
  toVtt,
  validateCues,
} from './subtitle-rules';
import { SUBTITLE_TRANSLATOR, SubtitleTranslator } from './subtitle-translator';
import {
  TRANSCRIPTION_ENGINE,
  TranscriptionEngine,
} from './transcription-engine';

const TICK_MS = 30_000;
export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60_000;
const SCAN_BATCH = 20;
const ACTIVE: SubtitleJobStatus[] = [
  SubtitleJobStatus.QUEUED,
  SubtitleJobStatus.TRANSCRIBING,
  SubtitleJobStatus.TRANSLATING,
];

/** Langue de l'URL : fr ou en, sinon 404. */
export function parseLanguage(lang: string): SubtitleLanguage {
  if (!isSubtitleLanguage(lang)) {
    throw new NotFoundException('Cette langue de sous-titres n’existe pas.');
  }
  return lang;
}

/**
 * Sous-titres automatiques : file de tâches persistée (une transcription à la fois, reprise après
 * redémarrage), transcription whisper.cpp, traduction fr ↔ en par l'API Claude, pistes par
 * (média, langue), gestion par l'église.
 */
@Injectable()
export class SubtitlesService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SubtitlesService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: AccessService,
    private readonly config: ConfigService<Env, true>,
    @Inject(TRANSCRIPTION_ENGINE)
    private readonly engine: TranscriptionEngine,
    @Inject(SUBTITLE_TRANSLATOR)
    private readonly translator: SubtitleTranslator,
  ) {}

  /** Fonction active : SUBTITLES_ENABLED, binaire et modèle whisper présents. */
  get enabled(): boolean {
    return (
      this.config.get('SUBTITLES_ENABLED', { infer: true }) &&
      this.engine.isAvailable()
    );
  }

  async onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appels directs de scan et runPending)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    if (!this.config.get('SUBTITLES_ENABLED', { infer: true })) return;
    if (!this.engine.isAvailable()) {
      this.logger.warn(
        'Sous-titres activés mais whisper (WHISPER_BIN, WHISPER_MODEL) est introuvable : fonction indisponible.',
      );
      return;
    }
    await this.resumeInterrupted();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Reprise après redémarrage : les tâches en cours repartent de la file. */
  async resumeInterrupted(): Promise<number> {
    const { count } = await this.prisma.subtitleJob.updateMany({
      where: {
        status: {
          in: [SubtitleJobStatus.TRANSCRIBING, SubtitleJobStatus.TRANSLATING],
        },
      },
      data: { status: SubtitleJobStatus.QUEUED, startedAt: null },
    });
    return count;
  }

  private async tick() {
    try {
      await this.scan();
      await this.runPending();
    } catch (error) {
      this.logger.warn(`Sous-titres : cycle reporté (${String(error)}).`);
    }
  }

  // ── Déclenchement automatique ──

  /**
   * Met en file les enseignements (audio, vidéo ; ni témoignages ni notes vocales) prêts et sans
   * tâche. `SUBTITLES_AUTO_MAX_AGE_DAYS` borne l'ancienneté (0 = rattrapage de tout l'existant).
   */
  async scan(now = new Date()): Promise<number> {
    if (!this.enabled) return 0;
    const days = this.config.get('SUBTITLES_AUTO_MAX_AGE_DAYS', {
      infer: true,
    });
    const media = await this.prisma.mediaFile.findMany({
      where: {
        kind: { in: [MediaKind.AUDIO, MediaKind.VIDEO] },
        status: MediaStatus.READY,
        forTestimony: false,
        subtitleJob: null,
        teachingsMedia: { some: {} },
        ...(days > 0
          ? { createdAt: { gte: new Date(now.getTime() - days * 86_400_000) } }
          : {}),
      },
      // Les plus récents d'abord : le dernier message avant le rattrapage de l'ancien
      orderBy: { createdAt: 'desc' },
      take: SCAN_BATCH,
      select: {
        id: true,
        teachingsMedia: { select: { language: true }, take: 1 },
      },
    });
    let queued = 0;
    for (const m of media) {
      const language = spokenLanguage(m.teachingsMedia[0]?.language);
      if (!language) continue;
      try {
        await this.prisma.subtitleJob.create({
          data: { mediaId: m.id, sourceLanguage: language },
        });
        queued += 1;
      } catch {
        // créée entre-temps (autre tick ou demande de l'église)
      }
    }
    return queued;
  }

  // ── File de tâches ──

  /** Traite les tâches échues, une par une. Un seul passage à la fois. */
  runPending(): Promise<void> {
    this.running ??= this.loop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async loop() {
    if (!this.enabled) return;
    for (;;) {
      const job = await this.prisma.subtitleJob.findFirst({
        where: {
          status: SubtitleJobStatus.QUEUED,
          runAfter: { lte: new Date() },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (!job) return;
      await this.processJob(job.id);
    }
  }

  private async setStatus(
    id: string,
    status: SubtitleJobStatus,
    extra: Prisma.SubtitleJobUpdateInput = {},
  ) {
    await this.prisma.subtitleJob.update({
      where: { id },
      data: { status, ...extra },
    });
  }

  private async processJob(jobId: string) {
    const job = await this.prisma.subtitleJob.findUnique({
      where: { id: jobId },
    });
    if (!job || job.status !== SubtitleJobStatus.QUEUED) return;
    await this.setStatus(jobId, SubtitleJobStatus.TRANSCRIBING, {
      attempts: { increment: 1 },
      startedAt: new Date(),
      error: null,
    });
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-subtitles-'));
    try {
      await this.generate(jobId, job.mediaId, job.force, dir);
      await this.setStatus(jobId, SubtitleJobStatus.READY, {
        finishedAt: new Date(),
        error: null,
      });
    } catch (error) {
      await this.fail(jobId, error);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async fail(jobId: string, error: unknown) {
    const known = error instanceof SubtitleError;
    if (!known) this.logger.error(`Sous-titres ${jobId} : ${String(error)}`);
    const message = known
      ? error.message
      : 'Une erreur inattendue est survenue. Réessayez plus tard.';
    const job = await this.prisma.subtitleJob.findUnique({
      where: { id: jobId },
    });
    if (!job) return; // média supprimé entre-temps
    const retry = (!known || error.retryable) && job.attempts < MAX_ATTEMPTS;
    await this.setStatus(
      jobId,
      retry ? SubtitleJobStatus.QUEUED : SubtitleJobStatus.FAILED,
      {
        error: message.slice(0, 500),
        runAfter: retry
          ? new Date(Date.now() + RETRY_DELAY_MS * job.attempts)
          : job.runAfter,
        finishedAt: retry ? null : new Date(),
      },
    );
  }

  /** Transcription puis traduction ; les pistes relues (EDITED) sont conservées sauf `force`. */
  private async generate(
    jobId: string,
    mediaId: string,
    force: boolean,
    dir: string,
  ) {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        id: true,
        status: true,
        originalPath: true,
        streamPath: true,
        durationSec: true,
        teachingsMedia: {
          select: {
            language: true,
            branch: {
              select: {
                organization: { select: { subtitlesAutoPublish: true } },
              },
            },
          },
          take: 1,
        },
        subtitleTracks: true,
      },
    });
    const teaching = media?.teachingsMedia[0];
    if (!media || !teaching || media.status !== MediaStatus.READY) {
      throw new SubtitleError('Le message n’est plus disponible.', false);
    }
    const source = spokenLanguage(teaching.language);
    if (!source) {
      throw new SubtitleError(
        'La langue du message n’est pas prise en charge (français ou anglais).',
        false,
      );
    }
    const target = otherLanguage(source);
    const publish = teaching.branch.organization.subtitlesAutoPublish;
    const track = (l: SubtitleLanguage) =>
      media.subtitleTracks.find((t) => t.language === l);

    // Langue parlée : on garde la piste relue, sinon transcription
    let cues: Cue[];
    const kept = track(source);
    if (kept?.source === SubtitleSource.EDITED && !force) {
      cues = kept.cues as unknown as Cue[];
    } else {
      const input = join(dir, 'input');
      await this.storage.download(
        media.streamPath ?? media.originalPath,
        input,
      );
      cues = await this.engine.transcribe(input, source, media.durationSec);
      await this.saveTrack(mediaId, source, {
        source: SubtitleSource.TRANSCRIPTION,
        translated: false,
        published: publish,
        cues,
      });
    }

    // Autre langue
    const keptTarget = track(target);
    if (keptTarget?.source === SubtitleSource.EDITED && !force) return;
    if (!this.translator.isAvailable()) {
      this.logger.warn('Traduction non configurée : une seule piste créée.');
      return;
    }
    await this.setStatus(jobId, SubtitleJobStatus.TRANSLATING);
    const translated = await this.translator.translate(cues, source, target);
    await this.saveTrack(mediaId, target, {
      source: SubtitleSource.TRANSLATION,
      translated: true,
      published: publish,
      cues: translated,
    });
  }

  private saveTrack(
    mediaId: string,
    language: SubtitleLanguage,
    data: {
      source: SubtitleSource;
      translated: boolean;
      published: boolean;
      cues: Cue[];
    },
  ) {
    const row = {
      ...data,
      cues: data.cues as unknown as Prisma.InputJsonValue,
      cuesCount: data.cues.length,
    };
    return this.prisma.subtitleTrack.upsert({
      where: { mediaId_language: { mediaId, language } },
      create: { mediaId, language, ...row },
      update: row,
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
        media: {
          select: {
            id: true,
            kind: true,
            status: true,
            durationSec: true,
            forTestimony: true,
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

  async overview(userId: string, teachingId: string) {
    const { media } = await this.mediaOf(userId, teachingId, false);
    const [job, tracks] = await Promise.all([
      this.prisma.subtitleJob.findUnique({ where: { mediaId: media.id } }),
      this.prisma.subtitleTrack.findMany({
        where: { mediaId: media.id },
        orderBy: { language: 'asc' },
        select: {
          language: true,
          source: true,
          translated: true,
          published: true,
          cuesCount: true,
          updatedAt: true,
        },
      }),
    ]);
    return {
      enabled: this.enabled,
      status: job?.status ?? 'NONE',
      error:
        job?.status === SubtitleJobStatus.READY || !job?.error
          ? null
          : currentLanguage() === 'en'
            ? toEnglish(400, job.error)
            : job.error,
      tracks,
    };
  }

  async getTrack(userId: string, teachingId: string, lang: SubtitleLanguage) {
    const { media } = await this.mediaOf(userId, teachingId, false);
    const track = await this.prisma.subtitleTrack.findUnique({
      where: { mediaId_language: { mediaId: media.id, language: lang } },
    });
    if (!track)
      throw new NotFoundException('Cette piste de sous-titres n’existe pas.');
    return {
      language: track.language,
      source: track.source,
      published: track.published,
      cues: track.cues as unknown as Cue[],
    };
  }

  async updateTrack(
    userId: string,
    teachingId: string,
    lang: SubtitleLanguage,
    input: Cue[],
  ) {
    const { teaching, media } = await this.mediaOf(userId, teachingId, true);
    const checked = validateCues(input, media.durationSec);
    if ('error' in checked) throw new BadRequestException(checked.error);
    const existing = await this.prisma.subtitleTrack.findUnique({
      where: { mediaId_language: { mediaId: media.id, language: lang } },
    });
    const saved = await this.saveTrack(media.id, lang, {
      source: SubtitleSource.EDITED,
      translated:
        existing?.translated ?? lang !== spokenLanguage(teaching.language),
      // Une piste créée à la main reste en brouillon jusqu'à sa publication
      published: existing?.published ?? false,
      cues: checked.cues,
    });
    return {
      language: saved.language,
      source: saved.source,
      published: saved.published,
      cues: checked.cues,
    };
  }

  async setPublished(
    userId: string,
    teachingId: string,
    lang: SubtitleLanguage,
    published: boolean,
  ) {
    const { media } = await this.mediaOf(userId, teachingId, true);
    const { count } = await this.prisma.subtitleTrack.updateMany({
      where: { mediaId: media.id, language: lang },
      data: { published },
    });
    if (count === 0) {
      throw new NotFoundException('Cette piste de sous-titres n’existe pas.');
    }
    return this.overview(userId, teachingId);
  }

  /** Relance : 409 si une tâche est en cours ; les pistes relues sont gardées sauf `force`. */
  async regenerate(userId: string, teachingId: string, force: boolean) {
    const { teaching, media } = await this.mediaOf(userId, teachingId, true);
    if (!this.enabled) {
      throw new ServiceUnavailableException(
        'Les sous-titres automatiques ne sont pas disponibles pour le moment.',
      );
    }
    const language = spokenLanguage(teaching.language);
    if (!language) {
      throw new BadRequestException(
        'Les sous-titres automatiques ne gèrent que le français et l’anglais.',
      );
    }
    if (
      media.status !== MediaStatus.READY ||
      (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
    ) {
      throw new BadRequestException(
        'Le fichier du message n’est pas encore prêt.',
      );
    }
    const inProgress = new ConflictException(
      'Les sous-titres sont déjà en cours de génération.',
    );
    const reset = await this.prisma.subtitleJob.updateMany({
      where: { mediaId: media.id, status: { notIn: ACTIVE } },
      data: {
        status: SubtitleJobStatus.QUEUED,
        sourceLanguage: language,
        error: null,
        attempts: 0,
        force,
        runAfter: new Date(),
        startedAt: null,
        finishedAt: null,
      },
    });
    if (reset.count === 0) {
      try {
        await this.prisma.subtitleJob.create({
          data: { mediaId: media.id, sourceLanguage: language, force },
        });
      } catch {
        throw inProgress; // tâche active existante (ou créée en même temps)
      }
    }
    void this.runPending().catch(() => undefined);
    return this.overview(userId, teachingId);
  }

  // ── Lecture publique ──

  /** VTT d'une piste publiée d'un enseignement visible ; null sinon (404). */
  async publicVtt(teachingId: string, lang: SubtitleLanguage) {
    const teaching = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
      select: { mediaId: true },
    });
    if (!teaching?.mediaId) return null;
    const track = await this.prisma.subtitleTrack.findFirst({
      where: { mediaId: teaching.mediaId, language: lang, published: true },
    });
    if (!track) return null;
    return {
      vtt: toVtt(track.cues as unknown as Cue[]),
      updatedAt: track.updatedAt,
      etag: `W/"${track.id}-${track.updatedAt.getTime()}"`,
    };
  }
}

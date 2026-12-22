import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import { QualifiedListensService } from '../engagement/qualified-listens.service';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogService, visibleTeaching } from '../teachings/catalog.service';
import { HistoryQueryDto, SaveProgressDto } from './dto/progress.dto';
import {
  isFinished,
  LIVE_SYNC_WINDOW_MS,
  nextListenedSec,
} from './playback-rules';
import { acceptableExternalDuration } from '../teachings/youtube';

const progressSelect = {
  teachingId: true,
  positionSec: true,
  durationSec: true,
  completed: true,
  listenedSec: true,
  updatedAt: true,
} as const;

/**
 * Avancement d'écoute des fidèles connectés : reprise de lecture et historique « Récents »,
 * synchronisés entre leurs appareils. Le comptage anonyme des écoutes (/listens) reste à part.
 */
@Injectable()
export class PlaybackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
    private readonly qualifiedListens: QualifiedListensService,
  ) {}

  /** Première durée remontée par le lecteur YouTube : enregistrée pour les statistiques. */
  private async learnExternalDuration(
    teachingId: string,
    teaching: { youtubeVideoId: string | null },
    reported: number | undefined,
  ): Promise<number | null> {
    const durationSec = teaching.youtubeVideoId
      ? acceptableExternalDuration(reported)
      : null;
    if (!durationSec) return null;
    await this.prisma.teaching.updateMany({
      where: { id: teachingId, externalDurationSec: null },
      data: { externalDurationSec: durationSec },
    });
    return durationSec;
  }

  /**
   * Enregistre la position (la plus récente l'emporte). Compte aussi une écoute qualifiée
   * (≥ 25 % de la durée ou ≥ 10 min, une par fidèle, enseignement et jour).
   */
  async saveProgress(userId: string, teachingId: string, dto: SaveProgressDto) {
    const teaching = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
      select: {
        youtubeVideoId: true,
        externalDurationSec: true,
        media: { select: { durationSec: true } },
      },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    // Vidéo YouTube : pas de fichier analysé, la durée vient du lecteur (retenue une seule fois)
    const knownDurationSec =
      teaching.media?.durationSec ??
      teaching.externalDurationSec ??
      (await this.learnExternalDuration(teachingId, teaching, dto.durationSec));
    await this.qualifiedListens.record(
      teachingId,
      { userId },
      dto.positionSec,
      knownDurationSec,
    );

    const now = new Date();
    const sent = dto.updatedAt ? new Date(dto.updatedAt) : now;
    const updatedAt = sent > now ? now : sent;
    const durationSec = dto.durationSec || knownDurationSec || null;
    const positionSec = durationSec
      ? Math.min(dto.positionSec, durationSec)
      : dto.positionSec;
    const completed = dto.completed ?? isFinished(positionSec, durationSec);

    const key = { userId_teachingId: { userId, teachingId } };
    const existing = await this.prisma.playbackProgress.findUnique({
      where: key,
      select: { ...progressSelect, listenedSyncedAt: true },
    });
    // Temps réellement écouté : cumul fiable, calculé même si la position est plus ancienne
    // (écoute hors ligne synchronisée plus tard)
    const listenedSec = nextListenedSec({
      previous: existing?.listenedSec ?? 0,
      sent: dto.listenedSec,
      positionBefore: existing?.positionSec,
      positionAfter: positionSec,
      lastSyncAt: existing?.listenedSyncedAt,
      now,
      live: now.getTime() - updatedAt.getTime() <= LIVE_SYNC_WINDOW_MS,
      durationSec: knownDurationSec,
    });
    const listened = { listenedSec, listenedSyncedAt: now };

    // Un autre appareil a déjà envoyé une écoute plus récente : on garde sa position
    if (existing && existing.updatedAt > updatedAt) {
      const { listenedSyncedAt: _ignored, ...current } = existing;
      void _ignored;
      return this.prisma.playbackProgress
        .update({
          where: key,
          data: listened,
          select: progressSelect,
        })
        .then((row) => ({ ...current, listenedSec: row.listenedSec }));
    }

    const data = {
      positionSec,
      durationSec,
      completed,
      updatedAt,
      ...listened,
    };
    return this.prisma.playbackProgress.upsert({
      where: key,
      create: { userId, teachingId, ...data },
      update: data,
      select: progressSelect,
    });
  }

  /** Historique, de la plus récente écoute à la plus ancienne (enseignements encore visibles). */
  async history(userId: string, query: HistoryQueryDto) {
    const where = { userId, teaching: visibleTeaching() };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.playbackProgress.findMany({
        where,
        select: progressSelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.playbackProgress.count({ where }),
    ]);
    const teachings = await this.catalog.presentVisibleByIds(
      rows.map((r) => r.teachingId),
      userId,
    );
    const items = rows.flatMap(({ teachingId, ...progress }) => {
      const teaching = teachings.get(teachingId);
      return teaching ? [{ ...teaching, progress }] : [];
    });
    return { items, total, page: query.page, limit: query.limit };
  }

  async remove(userId: string, teachingId: string) {
    await this.prisma.playbackProgress.deleteMany({
      where: { userId, teachingId },
    });
  }

  async clear(userId: string) {
    await this.prisma.playbackProgress.deleteMany({ where: { userId } });
  }
}

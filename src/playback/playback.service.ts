import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import { QualifiedListensService } from '../engagement/qualified-listens.service';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogService, visibleTeaching } from '../teachings/catalog.service';
import { HistoryQueryDto, SaveProgressDto } from './dto/progress.dto';
import { isFinished } from './playback-rules';

const progressSelect = {
  teachingId: true,
  positionSec: true,
  durationSec: true,
  completed: true,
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

  /**
   * Enregistre la position (la plus récente l'emporte). Compte aussi une écoute qualifiée
   * (≥ 25 % de la durée ou ≥ 10 min, une par fidèle, enseignement et jour).
   */
  async saveProgress(userId: string, teachingId: string, dto: SaveProgressDto) {
    const teaching = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
      select: { media: { select: { durationSec: true } } },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    await this.qualifiedListens.record(
      teachingId,
      { userId },
      dto.positionSec,
      teaching.media?.durationSec,
    );

    const now = new Date();
    const sent = dto.updatedAt ? new Date(dto.updatedAt) : now;
    const updatedAt = sent > now ? now : sent;
    const durationSec = dto.durationSec || teaching.media?.durationSec || null;
    const positionSec = durationSec
      ? Math.min(dto.positionSec, durationSec)
      : dto.positionSec;
    const completed = dto.completed ?? isFinished(positionSec, durationSec);

    const key = { userId_teachingId: { userId, teachingId } };
    const existing = await this.prisma.playbackProgress.findUnique({
      where: key,
      select: progressSelect,
    });
    // Un autre appareil a déjà envoyé une écoute plus récente : on la garde
    if (existing && existing.updatedAt > updatedAt) return existing;

    const data = { positionSec, durationSec, completed, updatedAt };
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

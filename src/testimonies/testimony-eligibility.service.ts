import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser } from '../common/decorators/current-user.decorator';
import {
  listenedPercent,
  reachedTestimonyThreshold,
} from '../playback/playback-rules';
import { PrismaService } from '../prisma/prisma.service';
import { visibleSeries, visibleTeaching } from '../teachings/catalog.service';
import { ImpactTeachingContext, TestimonyAccess } from './testimony-access';
import { TESTIMONY_REQUIRED_PERCENT } from './testimony-rules';

/**
 * Pourquoi un fidèle peut ou non témoigner.
 * - ELIGIBLE : au moins 80 % réellement écoutés ;
 * - NOT_ENOUGH_LISTENED : moins de 80 % (« Encore X % à écouter ») ; `canClaimAttendance` indique
 *   que « J'étais présent au culte » peut débloquer le témoignage ;
 * - STAFF : membre de l'équipe de l'église (pas de témoignage sur ses propres messages).
 */
export type EligibilityReason = 'ELIGIBLE' | 'NOT_ENOUGH_LISTENED' | 'STAFF';

export type Eligibility = {
  eligible: boolean;
  /** Part réellement écoutée (0 à 100) ; pour une série, celle du meilleur épisode */
  listenedPercent: number;
  requiredPercent: number;
  reason: EligibilityReason;
  /** Le fidèle a déjà un témoignage sur ce message (ou, pour une série, sur cet épisode) */
  hasTestimony: boolean;
  /** « J'étais présent au culte » peut débloquer le témoignage (non éligible par l'écoute) */
  canClaimAttendance: boolean;
};

export type SeriesEligibility = Eligibility & {
  /** Épisode retenu : le plus écouté (celui auquel le témoignage sera rattaché) */
  episode: {
    id: string;
    title: string;
    episodeNumber: number | null;
    listenedPercent: number;
  } | null;
};

/** Droit de témoigner : 80 % de la durée réellement écoutée (voir PlaybackProgress.listenedSec). */
@Injectable()
export class TestimonyEligibilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TestimonyAccess,
  ) {}

  private build(
    ctxStaff: boolean,
    best: { listenedSec: number; durationSec: number | null } | null,
    hasTestimony: boolean,
  ): Eligibility {
    const percent = best
      ? listenedPercent(best.listenedSec, best.durationSec)
      : 0;
    const reached =
      !!best && reachedTestimonyThreshold(best.listenedSec, best.durationSec);
    const reason: EligibilityReason = ctxStaff
      ? 'STAFF'
      : reached
        ? 'ELIGIBLE'
        : 'NOT_ENOUGH_LISTENED';
    return {
      eligible: reason === 'ELIGIBLE',
      listenedPercent: percent,
      requiredPercent: TESTIMONY_REQUIRED_PERCENT,
      reason,
      hasTestimony,
      canClaimAttendance: reason === 'NOT_ENOUGH_LISTENED',
    };
  }

  /** Éligibilité à un message. */
  async forTeaching(user: AuthUser, teachingId: string): Promise<Eligibility> {
    const ctx = await this.access.teaching(teachingId);
    return this.forContext(user, ctx);
  }

  async forContext(
    user: AuthUser,
    ctx: ImpactTeachingContext,
  ): Promise<Eligibility> {
    const [row, staff, existing] = await Promise.all([
      this.prisma.playbackProgress.findUnique({
        where: { userId_teachingId: { userId: user.id, teachingId: ctx.id } },
        select: {
          listenedSec: true,
          teaching: { select: { media: { select: { durationSec: true } } } },
        },
      }),
      this.access.isStaff(user.id, ctx),
      this.prisma.testimony.count({
        where: { userId: user.id, teachingId: ctx.id },
      }),
    ]);
    return this.build(
      staff,
      row
        ? {
            listenedSec: row.listenedSec,
            durationSec: row.teaching.media?.durationSec ?? null,
          }
        : null,
      existing > 0,
    );
  }

  /** Lignes d'écoute du fidèle pour les épisodes visibles d'une série. */
  private async seriesRows(userId: string, seriesId: string) {
    const episodes = await this.prisma.teaching.findMany({
      where: { AND: [visibleTeaching(), { seriesId }] },
      orderBy: [{ episodeNumber: 'asc' }, { publishedAt: 'asc' }],
      select: {
        id: true,
        title: true,
        episodeNumber: true,
        media: { select: { durationSec: true } },
        progress: { where: { userId }, select: { listenedSec: true } },
      },
    });
    return episodes.map((e) => ({
      id: e.id,
      title: e.title,
      episodeNumber: e.episodeNumber,
      listenedSec: e.progress[0]?.listenedSec ?? 0,
      durationSec: e.media?.durationSec ?? null,
    }));
  }

  /** Épisode le plus écouté (en proportion) d'une série. */
  private bestEpisode(rows: Awaited<ReturnType<typeof this.seriesRows>>) {
    let best: (typeof rows)[number] | null = null;
    let bestRatio = -1;
    for (const r of rows) {
      const ratio = r.durationSec ? r.listenedSec / r.durationSec : 0;
      if (ratio > bestRatio) {
        best = r;
        bestRatio = ratio;
      }
    }
    return best;
  }

  /** Éligibilité à une série ou un podcast : dès qu'un épisode est écouté à 80 %. */
  async forSeries(
    user: AuthUser,
    seriesId: string,
  ): Promise<SeriesEligibility> {
    const series = await this.prisma.series.findFirst({
      where: { AND: [visibleSeries(), { id: seriesId }] },
      select: { id: true },
    });
    if (!series) throw new NotFoundException('Série introuvable.');
    const rows = await this.seriesRows(user.id, seriesId);
    const best = this.bestEpisode(rows);
    let staff = false;
    if (best) {
      staff = await this.access.isStaff(
        user.id,
        await this.access.teaching(best.id),
      );
    }
    const hasTestimony =
      (await this.prisma.testimony.count({
        where: { userId: user.id, seriesId },
      })) > 0;
    const base = this.build(staff, best, hasTestimony);
    return {
      ...base,
      episode: best
        ? {
            id: best.id,
            title: best.title,
            episodeNumber: best.episodeNumber,
            listenedPercent: listenedPercent(
              best.listenedSec,
              best.durationSec,
            ),
          }
        : null,
    };
  }

  /**
   * Épisode auquel rattacher un témoignage de série. `episodeId` (facultatif) doit appartenir
   * à la série ; sans lui, l'épisode le plus écouté (le premier si rien n'a été écouté, utile
   * pour « J'étais présent au culte »).
   */
  async pickEpisode(userId: string, seriesId: string, episodeId?: string) {
    const series = await this.prisma.series.findFirst({
      where: { AND: [visibleSeries(), { id: seriesId }] },
      select: { id: true },
    });
    if (!series) throw new NotFoundException('Série introuvable.');
    const rows = await this.seriesRows(userId, seriesId);
    if (rows.length === 0) throw new NotFoundException('Série introuvable.');
    if (episodeId) {
      const chosen = rows.find((r) => r.id === episodeId);
      if (!chosen) {
        throw new NotFoundException(
          'Cet épisode ne fait pas partie de la série.',
        );
      }
      return chosen.id;
    }
    return (this.bestEpisode(rows) ?? rows[0]).id;
  }

  /**
   * Vérifie le droit d'envoyer un témoignage sur un message ; renvoie la part écoutée à
   * enregistrer avec le témoignage. « Présent au culte » dispense du seuil de 80 %.
   */
  async assertCanTestify(
    user: AuthUser,
    ctx: ImpactTeachingContext,
    attendedService: boolean,
  ): Promise<number> {
    const e = await this.forContext(user, ctx);
    if (!e.eligible && !attendedService) {
      throw new ForbiddenException(
        'Écoutez au moins 80 % de ce message pour témoigner, ou indiquez que vous étiez présent(e) au culte.',
      );
    }
    return e.listenedPercent;
  }
}

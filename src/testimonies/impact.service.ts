import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { TeachingCountersService } from '../engagement/teaching-counters.service';
import { notStaffOf } from '../engagement/staff-sql';
import {
  ImpactReason,
  Prisma,
  TestimonyStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ImpactDto } from './dto/testimonies.dto';
import { ImpactTeachingContext, TestimonyAccess } from './testimony-access';
import {
  emptyReasonCounts,
  IMPACT_RATE_LIMIT,
  normalizeReasons,
  SlidingWindowLimiter,
  TESTIMONY_RATE_LIMIT,
} from './testimony-rules';

const STAFF_TESTIMONY_MESSAGE =
  "Merci pour votre cœur ! Comme vous faites partie de l'équipe de cette église, vous ne pouvez pas publier de témoignage sur ses prédications. Votre « m'a aidé » reste bien sûr possible.";

/** « Ce message m'a aidé » : réaction d'un fidèle et témoignage facultatif. */
@Injectable()
export class ImpactService {
  private readonly reactionLimiter = new SlidingWindowLimiter(
    IMPACT_RATE_LIMIT.max,
    IMPACT_RATE_LIMIT.windowMs,
  );
  private readonly testimonyLimiter = new SlidingWindowLimiter(
    TESTIMONY_RATE_LIMIT.max,
    TESTIMONY_RATE_LIMIT.windowMs,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TestimonyAccess,
    private readonly counters: TeachingCountersService,
  ) {}

  private async helpedCount(teachingId: string) {
    const map = await this.counters.helpedCountByTeaching([teachingId]);
    return map.get(teachingId) ?? 0;
  }

  /** Raisons choisies (hors équipe de l'église), toutes présentes. */
  private async reasonCounts(ctx: ImpactTeachingContext) {
    const rows = await this.prisma.$queryRaw<{ reason: string; n: number }[]>`
      SELECT r.reason::text AS reason, COUNT(*)::int AS n
      FROM teaching_impacts i
      CROSS JOIN LATERAL unnest(i.reasons) AS r(reason)
      WHERE i.teaching_id = ${ctx.id}::uuid
        AND ${notStaffOf(Prisma.raw('i.user_id'), Prisma.sql`${ctx.organizationId}::uuid`)}
      GROUP BY r.reason`;
    const counts = emptyReasonCounts();
    for (const row of rows) counts[row.reason as ImpactReason] = row.n;
    return counts;
  }

  private checkReactionLimit(userId: string) {
    if (!this.reactionLimiter.allows(userId)) {
      throw new HttpException(
        'Vous avez réagi à beaucoup de messages en peu de temps. Patientez une minute puis réessayez.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Dire qu'un message a aidé (une réaction par personne, mise à jour si renvoyée). */
  async react(user: AuthUser, teachingId: string, dto: ImpactDto) {
    const ctx = await this.access.teaching(teachingId);
    this.checkReactionLimit(user.id);
    const reasons = normalizeReasons(dto.reasons);
    const existing = await this.prisma.teachingImpact.findUnique({
      where: { teachingId_userId: { teachingId, userId: user.id } },
      select: {
        id: true,
        testimony: { select: { id: true, text: true, hiddenByAdmin: true } },
      },
    });
    const text = typeof dto.testimony === 'string' ? dto.testimony : undefined;
    const textChanged =
      text !== undefined && existing?.testimony?.text !== text;
    if (text !== undefined && (await this.access.isStaff(user.id, ctx))) {
      throw new ForbiddenException(STAFF_TESTIMONY_MESSAGE);
    }
    if (textChanged && !this.testimonyLimiter.allows(user.id)) {
      throw new HttpException(
        'Merci pour vos témoignages ! Vous en avez partagé plusieurs en peu de temps : réessayez dans un moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const testimony = await this.prisma.$transaction(async (tx) => {
      const impact = await tx.teachingImpact.upsert({
        where: { teachingId_userId: { teachingId, userId: user.id } },
        create: { teachingId, userId: user.id, reasons },
        update: { reasons },
        select: { id: true },
      });
      const current = existing?.testimony ?? null;
      const select = { id: true, status: true } as const;
      if (dto.testimony === null) {
        if (current) await tx.testimony.delete({ where: { id: current.id } });
        return null;
      }
      if (text !== undefined && !current) {
        return tx.testimony.create({
          data: {
            impactId: impact.id,
            teachingId,
            userId: user.id,
            text,
            anonymous: dto.anonymous ?? false,
          },
          select,
        });
      }
      if (!current) return null;
      if (textChanged) {
        // Texte modifié : nouvelle relecture par l'église
        await this.access.resolveReports(tx, current.id);
        return tx.testimony.update({
          where: { id: current.id },
          data: {
            text,
            status: TestimonyStatus.PENDING,
            rejectionReason: null,
            moderatedAt: null,
            moderatedById: null,
            submittedAt: new Date(),
            ...(dto.anonymous !== undefined
              ? { anonymous: dto.anonymous }
              : {}),
            ...(current.hiddenByAdmin
              ? {}
              : { isHidden: false, hiddenReason: null, hiddenAt: null }),
          },
          select,
        });
      }
      return tx.testimony.update({
        where: { id: current.id },
        data: dto.anonymous !== undefined ? { anonymous: dto.anonymous } : {},
        select,
      });
    });

    this.reactionLimiter.record(user.id);
    if (textChanged) this.testimonyLimiter.record(user.id);
    return {
      helped: true as const,
      helpedCount: await this.helpedCount(teachingId),
      testimony,
    };
  }

  /** Retirer sa réaction (et son témoignage). Idempotent. */
  async remove(user: AuthUser, teachingId: string) {
    await this.access.teaching(teachingId, false);
    this.checkReactionLimit(user.id);
    await this.prisma.teachingImpact.deleteMany({
      where: { teachingId, userId: user.id },
    });
    this.reactionLimiter.record(user.id);
    return {
      helped: false as const,
      helpedCount: await this.helpedCount(teachingId),
    };
  }

  /** Compteurs publics et réaction du fidèle connecté. */
  async get(teachingId: string, viewer?: AuthUser) {
    const ctx = await this.access.teaching(teachingId);
    const [helpedCount, reasons, mine] = await Promise.all([
      this.helpedCount(teachingId),
      this.reasonCounts(ctx),
      viewer
        ? this.prisma.teachingImpact.findUnique({
            where: { teachingId_userId: { teachingId, userId: viewer.id } },
            select: {
              reasons: true,
              testimony: {
                select: {
                  id: true,
                  text: true,
                  status: true,
                  anonymous: true,
                  rejectionReason: true,
                  isHidden: true,
                },
              },
            },
          })
        : null,
    ]);
    return {
      helpedCount,
      reasons,
      mine: mine
        ? {
            reasons: mine.reasons,
            testimony: mine.testimony
              ? {
                  id: mine.testimony.id,
                  text: mine.testimony.text,
                  status: mine.testimony.status,
                  anonymous: mine.testimony.anonymous,
                  rejectionReason: mine.testimony.rejectionReason,
                  /** Publié mais retiré de l'affichage (signalements ou modération) */
                  hidden: mine.testimony.isHidden,
                }
              : null,
          }
        : null,
    };
  }

  /** Back-office : statistiques d'une prédication (tous statuts). */
  async stats(user: AuthUser, teachingId: string) {
    const ctx = await this.access.teaching(teachingId, false);
    if (!(await this.access.canViewStats(user, ctx.branchId))) {
      throw new ForbiddenException(
        "Ces statistiques sont réservées à l'équipe de l'église.",
      );
    }
    const [helpedCount, reasons, byStatus] = await Promise.all([
      this.helpedCount(teachingId),
      this.reasonCounts(ctx),
      this.prisma.testimony.groupBy({
        by: ['status'],
        where: { teachingId },
        _count: { _all: true },
      }),
    ]);
    const testimonies = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
    for (const row of byStatus) testimonies[row.status] = row._count._all;
    return { helpedCount, reasons, testimonies };
  }
}

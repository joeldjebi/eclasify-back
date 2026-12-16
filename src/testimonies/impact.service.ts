import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { TeachingCountersService } from '../engagement/teaching-counters.service';
import { notStaffOf } from '../engagement/staff-sql';
import {
  ImpactReason,
  MediaKind,
  MediaStatus,
  Prisma,
  TestimonyFormat,
  TestimonyStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ImpactDto } from './dto/testimonies.dto';
import { ImpactTeachingContext, TestimonyAccess } from './testimony-access';
import { TestimonyEligibilityService } from './testimony-eligibility.service';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from './testimony-media.service';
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
    private readonly eligibility: TestimonyEligibilityService,
    private readonly media: TestimonyMediaService,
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

  /**
   * Contrôle le fichier d'un témoignage en voix ou en vidéo : envoyé par ce fidèle, du bon type,
   * pas en échec, pas déjà joint à un autre témoignage.
   */
  private async checkMedia(
    userId: string,
    format: 'VOICE' | 'VIDEO',
    mediaId: string,
    currentTestimonyId: string | undefined,
  ) {
    const media = await this.prisma.mediaFile.findFirst({
      where: { id: mediaId, uploadedById: userId, forTestimony: true },
      select: {
        id: true,
        kind: true,
        status: true,
        testimonies: { select: { id: true } },
      },
    });
    if (!media) throw new NotFoundException('Fichier introuvable.');
    if (
      media.kind !== (format === 'VOICE' ? MediaKind.AUDIO : MediaKind.VIDEO)
    ) {
      throw new BadRequestException(
        'Le fichier envoyé ne correspond pas au format choisi.',
      );
    }
    if (media.status === MediaStatus.FAILED) {
      throw new BadRequestException(
        'Ce fichier n’a pas pu être traité. Enregistrez-le de nouveau puis réessayez.',
      );
    }
    if (media.testimonies.some((t) => t.id !== currentTestimonyId)) {
      throw new BadRequestException(
        'Ce fichier est déjà joint à un autre témoignage.',
      );
    }
  }

  /**
   * Dire qu'un message a aidé (une réaction par personne, mise à jour si renvoyée), avec
   * un témoignage facultatif : écrit, note vocale ou vidéo. Un nouveau témoignage exige 80 %
   * du message réellement écoutés (ou « présent au culte »). `seriesId` : témoignage de série,
   * rattaché à l'épisode `teachingId`.
   */
  async react(
    user: AuthUser,
    teachingId: string,
    dto: ImpactDto,
    seriesRoute?: string,
  ) {
    const ctx = await this.access.teaching(teachingId);
    // Un témoignage sur un épisode est toujours rattaché à sa série
    const seriesId = seriesRoute ?? ctx.seriesId ?? undefined;
    this.checkReactionLimit(user.id);
    const reasons = normalizeReasons(dto.reasons);
    const existing = await this.prisma.teachingImpact.findUnique({
      where: { teachingId_userId: { teachingId, userId: user.id } },
      select: {
        id: true,
        testimony: {
          select: {
            id: true,
            text: true,
            hiddenByAdmin: true,
            format: true,
            mediaId: true,
            anonymous: true,
          },
        },
      },
    });
    const current0 = existing?.testimony ?? null;
    const text = typeof dto.testimony === 'string' ? dto.testimony : undefined;
    const format: TestimonyFormat =
      dto.format ??
      (text === undefined && current0 ? current0.format : TestimonyFormat.TEXT);
    const isMedia = format !== TestimonyFormat.TEXT;
    const mediaFormat = isMedia ? format : null;

    // Voix et vidéo : jamais anonymes, consentement obligatoire (dès qu'on envoie un fichier)
    if (isMedia && dto.anonymous === true) {
      throw new BadRequestException(
        'Une note vocale ou une vidéo ne peut pas être anonyme : votre voix ou votre visage sera reconnaissable.',
      );
    }
    const newMediaId =
      mediaFormat && dto.mediaId && dto.mediaId !== current0?.mediaId
        ? dto.mediaId
        : undefined;
    if (mediaFormat && !dto.mediaId && current0?.format !== format) {
      throw new BadRequestException(
        'Envoyez d’abord votre note vocale ou votre vidéo, puis joignez-la à votre témoignage.',
      );
    }
    if (newMediaId && dto.consentMedia !== true) {
      throw new BadRequestException(
        'Pour partager votre voix ou votre visage, cochez la case de consentement.',
      );
    }
    if (mediaFormat && newMediaId) {
      await this.checkMedia(user.id, mediaFormat, newMediaId, current0?.id);
    }

    const submitting = text !== undefined || newMediaId !== undefined;
    const textChanged = isMedia
      ? newMediaId !== undefined ||
        (text !== undefined && current0?.text !== text)
      : text !== undefined &&
        (current0?.text !== text || current0.format !== TestimonyFormat.TEXT);
    if (!isMedia && dto.mediaId) {
      throw new BadRequestException(
        'Choisissez la note vocale ou la vidéo pour joindre ce fichier.',
      );
    }
    if (submitting && (await this.access.isStaff(user.id, ctx))) {
      throw new ForbiddenException(STAFF_TESTIMONY_MESSAGE);
    }
    // Nouveau témoignage : 80 % réellement écoutés, ou présent au culte
    let listenedAtSubmit: number | null = null;
    const attended = dto.attendedService === true;
    if (submitting && !current0) {
      listenedAtSubmit = await this.eligibility.assertCanTestify(
        user,
        ctx,
        attended,
      );
    }
    if (textChanged && !this.testimonyLimiter.allows(user.id)) {
      throw new HttpException(
        'Merci pour vos témoignages ! Vous en avez partagé plusieurs en peu de temps : réessayez dans un moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const mediaData = (): Prisma.TestimonyUncheckedUpdateInput => ({
      format,
      mediaId: isMedia ? (newMediaId ?? current0?.mediaId ?? null) : null,
      ...(newMediaId ? { mediaConsentAt: new Date() } : {}),
      ...(!isMedia ? { mediaConsentAt: null } : {}),
    });
    let discardMediaId: string | null = null;

    const testimony = await this.prisma.$transaction(async (tx) => {
      const impact = await tx.teachingImpact.upsert({
        where: { teachingId_userId: { teachingId, userId: user.id } },
        create: { teachingId, userId: user.id, reasons },
        update: { reasons },
        select: { id: true },
      });
      const current = current0;
      const select = { id: true, status: true } as const;
      if (dto.testimony === null) {
        if (current) {
          await tx.testimony.delete({ where: { id: current.id } });
          discardMediaId = current.mediaId;
        }
        return null;
      }
      if (submitting && !current) {
        return tx.testimony.create({
          data: {
            impactId: impact.id,
            teachingId,
            userId: user.id,
            text: text ?? '',
            anonymous: isMedia ? false : (dto.anonymous ?? false),
            format,
            mediaId: isMedia ? newMediaId : null,
            mediaConsentAt: isMedia ? new Date() : null,
            attendedService: attended,
            listenedPercent: listenedAtSubmit,
            seriesId: seriesId ?? null,
          },
          select,
        });
      }
      if (!current) return null;
      if (textChanged) {
        // Contenu modifié : nouvelle relecture par l'église
        await this.access.resolveReports(tx, current.id);
        if (isMedia && newMediaId && current.mediaId) {
          discardMediaId = current.mediaId;
        }
        if (!isMedia && current.mediaId) discardMediaId = current.mediaId;
        return tx.testimony.update({
          where: { id: current.id },
          data: {
            text:
              text ??
              (isMedia && current.format === format ? current.text : ''),
            ...mediaData(),
            status: TestimonyStatus.PENDING,
            rejectionReason: null,
            moderatedAt: null,
            moderatedById: null,
            submittedAt: new Date(),
            ...(isMedia
              ? { anonymous: false }
              : dto.anonymous !== undefined
                ? { anonymous: dto.anonymous }
                : {}),
            ...(attended ? { attendedService: true } : {}),
            ...(seriesId ? { seriesId } : {}),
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
    if (discardMediaId) await this.media.discard(discardMediaId);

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
                  format: true,
                  attendedService: true,
                  listenedPercent: true,
                  mediaConsentAt: true,
                  seriesId: true,
                  media: { select: testimonyMediaSelect },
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
                  format: mine.testimony.format,
                  media: await this.media.presentMedia(mine.testimony.media),
                  attendedService: mine.testimony.attendedService,
                  listenedPercent: mine.testimony.listenedPercent,
                  mediaConsentAt: mine.testimony.mediaConsentAt,
                  seriesId: mine.testimony.seriesId,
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

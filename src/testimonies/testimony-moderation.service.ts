import {
  HlsPlaylistService,
  hlsPlaybackSelect,
} from '../media/hls/hls-playlist.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import {
  MediaStatus,
  Prisma,
  TestimonyStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  AdminTestimoniesQueryDto,
  AdminTestimonyVisibilityDto,
  ModerateTestimonyDto,
  OrgTestimoniesQueryDto,
} from './dto/testimonies.dto';
import { TestimonyAccess } from './testimony-access';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from './testimony-media.service';
import { testimonyDisplayName } from './testimony-rules';

const personName = (u: { firstName: string | null; lastName: string | null }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || 'Fidèle';

const moderationSelect = {
  id: true,
  text: true,
  anonymous: true,
  format: true,
  attendedService: true,
  listenedPercent: true,
  mediaConsentAt: true,
  media: { select: testimonyMediaSelect },
  series: { select: { id: true, title: true } },
  status: true,
  rejectionReason: true,
  createdAt: true,
  submittedAt: true,
  moderatedAt: true,
  isHidden: true,
  hiddenByAdmin: true,
  hiddenReason: true,
  hiddenAt: true,
  impact: { select: { reasons: true } },
  user: { select: { id: true, firstName: true, lastName: true } },
  moderatedBy: { select: { id: true, firstName: true, lastName: true } },
  reports: {
    where: { resolvedAt: null },
    select: { reason: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  },
  teaching: {
    select: {
      id: true,
      title: true,
      status: true,
      hiddenByAdmin: true,
      branchId: true,
      preacher: { select: { firstName: true, lastName: true } },
      media: {
        select: {
          durationSec: true,
          streamPath: true,
          videoPath: true,
          ...hlsPlaybackSelect,
        },
      },
      branch: {
        select: {
          name: true,
          organization: { select: { id: true, name: true } },
        },
      },
    },
  },
} satisfies Prisma.TestimonySelect;

type ModerationRow = Prisma.TestimonyGetPayload<{
  select: typeof moderationSelect;
}>;

/** Relecture des témoignages : back-office de l'église et console Super Admin. */
@Injectable()
export class TestimonyModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: TestimonyAccess,
    private readonly audit: AuditService,
    private readonly hls: HlsPlaylistService,
    private readonly testimonyMedia: TestimonyMediaService,
  ) {}

  private async present(r: ModerationRow) {
    const media = r.teaching.media;
    return {
      id: r.id,
      text: r.text,
      reasons: r.impact.reasons,
      anonymous: r.anonymous,
      /** TEXT, VOICE ou VIDEO */
      format: r.format,
      /** Note vocale ou vidéo à écouter / regarder avant de valider (url temporaire) */
      media: await this.testimonyMedia.presentMedia(r.media),
      /** Mention « Présent au culte » : débloqué sans les 80 % d'écoute */
      attendedService: r.attendedService,
      /** « Écouté à X % » au moment de l'envoi (null pour les anciens témoignages) */
      listenedPercent: r.listenedPercent,
      /** Date du consentement à montrer la voix / le visage */
      mediaConsentAt: r.mediaConsentAt,
      series: r.series,
      status: r.status,
      rejectionReason: r.rejectionReason,
      createdAt: r.createdAt,
      submittedAt: r.submittedAt,
      moderatedAt: r.moderatedAt,
      moderatedBy: r.moderatedBy
        ? { id: r.moderatedBy.id, name: personName(r.moderatedBy) }
        : null,
      author: {
        id: r.user.id,
        /** Nom affiché publiquement (prénom seul ou « Un fidèle ») */
        displayName: testimonyDisplayName(r.user.firstName, r.anonymous),
        /** Nom complet, visible seulement par la modération */
        name: personName(r.user),
      },
      hidden: {
        isHidden: r.isHidden,
        byAdmin: r.hiddenByAdmin,
        reason: r.hiddenReason,
        at: r.hiddenAt,
      },
      reports: {
        count: r.reports.length,
        notes: r.reports.flatMap((x) => (x.reason ? [x.reason] : [])),
        lastReportedAt: r.reports[0]?.createdAt ?? null,
      },
      teaching: {
        id: r.teaching.id,
        title: r.teaching.title,
        status: r.teaching.status,
        hiddenByAdmin: r.teaching.hiddenByAdmin,
        preacherName: personName(r.teaching.preacher),
        mediaKind: media?.kind ?? 'AUDIO',
        durationSec: media?.durationSec ?? null,
        streamUrl: media?.streamPath
          ? await this.storage.signedUrl(media.streamPath)
          : null,
        videoUrl: media?.videoPath
          ? await this.storage.signedUrl(media.videoPath)
          : null,
        ...(await this.hls.present(media)),
      },
      branch: { id: r.teaching.branchId, name: r.teaching.branch.name },
      organization: r.teaching.branch.organization,
    };
  }

  private async countsByStatus(where: Prisma.TestimonyWhereInput) {
    const rows = await this.prisma.testimony.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    });
    const counts = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
  }

  private async orgBranches(user: AuthUser, organizationId: string) {
    const branchIds = await this.access.moderatedBranchIds(
      user,
      organizationId,
    );
    if (branchIds.length === 0) {
      if (user.isSuperAdmin) {
        throw new NotFoundException('Organisation introuvable.');
      }
      throw new ForbiddenException(
        "La relecture des témoignages est réservée aux responsables et prédicateurs de l'église.",
      );
    }
    return branchIds;
  }

  /**
   * Témoignages des branches que l'utilisateur relit (À valider par défaut), du plus ancien
   * au plus récent pour « À valider », du plus récent au plus ancien sinon.
   */
  async listForOrganization(
    user: AuthUser,
    organizationId: string,
    query: OrgTestimoniesQueryDto,
  ) {
    const branchIds = await this.orgBranches(user, organizationId);
    const base: Prisma.TestimonyWhereInput = {
      AND: [
        { teaching: { branchId: { in: branchIds } } },
        query.branchId ? { teaching: { branchId: query.branchId } } : {},
        query.teachingId ? { teachingId: query.teachingId } : {},
      ],
    };
    const order = query.status === TestimonyStatus.PENDING ? 'asc' : 'desc';
    const [rows, counts] = await Promise.all([
      this.prisma.testimony.findMany({
        where: { AND: [base, { status: query.status }] },
        select: moderationSelect,
        orderBy: [{ submittedAt: order }, { id: order }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      this.countsByStatus(base),
    ]);
    const page = rows.slice(0, query.limit);
    return {
      items: await Promise.all(page.map((r) => this.present(r))),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
      counts,
    };
  }

  /** Nombre de témoignages à valider (badge de navigation) ; 0 sans droit de relecture. */
  async pendingCount(user: AuthUser, organizationId: string) {
    const branchIds = await this.access.moderatedBranchIds(
      user,
      organizationId,
    );
    if (branchIds.length === 0) return { pending: 0 };
    const pending = await this.prisma.testimony.count({
      where: {
        status: TestimonyStatus.PENDING,
        teaching: { branchId: { in: branchIds } },
      },
    });
    return { pending };
  }

  /** Publier ou refuser (motif obligatoire) un témoignage. */
  async moderate(user: AuthUser, id: string, dto: ModerateTestimonyDto) {
    const testimony = await this.prisma.testimony.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        teachingId: true,
        isHidden: true,
        hiddenByAdmin: true,
        media: { select: { status: true } },
        teaching: { select: { branchId: true } },
      },
    });
    if (!testimony) throw new NotFoundException('Témoignage introuvable.');
    if (!(await this.access.canModerate(user, testimony.teaching.branchId))) {
      throw new ForbiddenException(
        "La relecture des témoignages est réservée aux responsables et prédicateurs de l'église.",
      );
    }
    if (dto.action === 'reject' && !dto.reason) {
      throw new BadRequestException(
        'Indiquez le motif du refus : il aidera le fidèle à comprendre.',
      );
    }
    if (
      dto.action === 'approve' &&
      testimony.hiddenByAdmin &&
      !user.isSuperAdmin
    ) {
      throw new ForbiddenException(
        "Ce témoignage a été retiré par l'équipe Eclesify : il ne peut pas être republié depuis l'église.",
      );
    }
    if (dto.action === 'approve' && testimony.media) {
      if (testimony.media.status !== MediaStatus.READY) {
        throw new BadRequestException(
          'La note vocale ou la vidéo est encore en cours de traitement. Réessayez dans un instant.',
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const moderated = { moderatedById: user.id, moderatedAt: new Date() };
      if (dto.action === 'approve') {
        await tx.testimony.update({
          where: { id },
          data: {
            ...moderated,
            status: TestimonyStatus.APPROVED,
            rejectionReason: null,
            // Republié par l'église après des signalements : de nouveau visible
            ...(testimony.isHidden && !testimony.hiddenByAdmin
              ? { isHidden: false, hiddenReason: null, hiddenAt: null }
              : {}),
          },
        });
      } else {
        await tx.testimony.update({
          where: { id },
          data: {
            ...moderated,
            status: TestimonyStatus.REJECTED,
            rejectionReason: dto.reason,
          },
        });
      }
      await this.access.resolveReports(tx, id);
    });
    await this.audit.log({
      actorId: user.id,
      action: `testimony.${dto.action}`,
      entityType: 'testimony',
      entityId: id,
      data: {
        teachingId: testimony.teachingId,
        previousStatus: testimony.status,
        ...(dto.reason ? { reason: dto.reason } : {}),
      },
    });
    return this.findOne(id);
  }

  private async findOne(id: string) {
    const row = await this.prisma.testimony.findUniqueOrThrow({
      where: { id },
      select: moderationSelect,
    });
    return this.present(row);
  }

  /** Super Admin : tous les ministères, filtrables par église, statut et visibilité. */
  async listAll(query: AdminTestimoniesQueryDto) {
    const base: Prisma.TestimonyWhereInput = {
      AND: [
        query.organizationId
          ? { teaching: { branch: { organizationId: query.organizationId } } }
          : {},
        query.hidden !== undefined ? { isHidden: query.hidden } : {},
        ...searchWords(query.search).map((w) => ({
          OR: [
            { text: { contains: w, mode: 'insensitive' as const } },
            {
              teaching: {
                title: { contains: w, mode: 'insensitive' as const },
              },
            },
          ],
        })),
      ],
    };
    const where: Prisma.TestimonyWhereInput = query.status
      ? { AND: [base, { status: query.status }] }
      : base;
    const [rows, total, counts, hidden] = await Promise.all([
      this.prisma.testimony.findMany({
        where,
        select: moderationSelect,
        orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.testimony.count({ where }),
      this.countsByStatus(base),
      this.prisma.testimony.count({
        where: { AND: [where, { isHidden: true }] },
      }),
    ]);
    return {
      items: await Promise.all(rows.map((r) => this.present(r))),
      total,
      page: query.page,
      limit: query.limit,
      counts: { ...counts, HIDDEN: hidden },
    };
  }

  /** Super Admin : masquer (motif obligatoire) ou réafficher un témoignage. */
  async setVisibility(
    user: AuthUser,
    id: string,
    dto: AdminTestimonyVisibilityDto,
  ) {
    const exists = await this.prisma.testimony.findUnique({
      where: { id },
      select: { teachingId: true, isHidden: true },
    });
    if (!exists) throw new NotFoundException('Témoignage introuvable.');
    if (dto.hidden && !dto.reason) {
      throw new BadRequestException(
        'Indiquez le motif du masquage : il sera visible par l’église.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.testimony.update({
        where: { id },
        data: dto.hidden
          ? {
              isHidden: true,
              hiddenByAdmin: true,
              hiddenReason: dto.reason,
              hiddenAt: new Date(),
            }
          : {
              isHidden: false,
              hiddenByAdmin: false,
              hiddenReason: null,
              hiddenAt: null,
            },
      });
      await this.access.resolveReports(tx, id);
    });
    await this.audit.log({
      actorId: user.id,
      action: dto.hidden ? 'testimony.admin_hide' : 'testimony.admin_unhide',
      entityType: 'testimony',
      entityId: id,
      data: {
        teachingId: exists.teachingId,
        ...(dto.reason ? { reason: dto.reason } : {}),
      },
    });
    return this.findOne(id);
  }
}

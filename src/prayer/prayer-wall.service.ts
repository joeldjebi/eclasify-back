import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage } from '../common/i18n/language';
import {
  PrayerWallStatus,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminWallQueryDto,
  AdminWallVisibilityDto,
  ModerateWallPostDto,
  OrgWallQueryDto,
  PrayerCursorDto,
  PrayerReportDto,
  WallListQueryDto,
} from './dto/prayer.dto';
import { PrayerAccess } from './prayer-access';
import { PrayerNotifier } from './prayer-notifier';
import {
  PRAYER_WALL_AUTO_HIDDEN_REASON,
  PRAYER_WALL_AUTO_HIDE_REPORTS,
  wallDisplayName,
} from './prayer-rules';

/** Publication lisible par tous : validée par l'église, non masquée, église vérifiée. */
export const publishedWallPost = (): Prisma.PrayerWallPostWhereInput => ({
  status: PrayerWallStatus.APPROVED,
  isHidden: false,
  organization: { verificationStatus: VerificationStatus.VERIFIED },
});

const postSelect = {
  id: true,
  userId: true,
  text: true,
  anonymous: true,
  status: true,
  rejectionReason: true,
  prayCount: true,
  isHidden: true,
  createdAt: true,
  moderatedAt: true,
  user: { select: { firstName: true } },
  organization: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.PrayerWallPostSelect;

type PostRow = Prisma.PrayerWallPostGetPayload<{ select: typeof postSelect }>;

/** Mur de prière : lecture publique, « Je prie », signalements, modération par l'église et le Super Admin. */
@Injectable()
export class PrayerWallService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PrayerAccess,
    private readonly notifier: PrayerNotifier,
    private readonly audit: AuditService,
  ) {}

  private async prayedSet(user: AuthUser | undefined, ids: string[]) {
    if (!user || ids.length === 0) return new Set<string>();
    const rows = await this.prisma.prayerWallPrayer.findMany({
      where: { userId: user.id, postId: { in: ids } },
      select: { postId: true },
    });
    return new Set(rows.map((r) => r.postId));
  }

  private publicPost(
    r: PostRow,
    user: AuthUser | undefined,
    prayed: Set<string>,
    lang: AppLanguage,
  ) {
    return {
      id: r.id,
      text: r.text,
      displayName: wallDisplayName(r.user.firstName, r.anonymous, lang),
      organization: r.organization,
      prayCount: r.prayCount,
      prayedByMe: prayed.has(r.id),
      mine: user?.id === r.userId,
      createdAt: r.createdAt,
    };
  }

  /** Mur public, du plus récent au plus ancien : `{ items, nextCursor }`. */
  async list(
    query: WallListQueryDto,
    user: AuthUser | undefined,
    lang: AppLanguage,
  ) {
    const rows = await this.prisma.prayerWallPost.findMany({
      where: {
        AND: [
          publishedWallPost(),
          query.organizationId ? { organizationId: query.organizationId } : {},
        ],
      },
      select: postSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    const prayed = await this.prayedSet(
      user,
      page.map((r) => r.id),
    );
    return {
      items: page.map((r) => this.publicPost(r, user, prayed, lang)),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  private async published(id: string) {
    const post = await this.prisma.prayerWallPost.findFirst({
      where: { AND: [publishedWallPost(), { id }] },
      select: { id: true, userId: true, prayCount: true },
    });
    if (!post) throw new NotFoundException('Publication introuvable.');
    return post;
  }

  /** « Je prie 🙏 » : une fois par fidèle ; prévient l'auteur. */
  async pray(user: AuthUser, id: string) {
    const post = await this.published(id);
    if (post.userId === user.id) {
      throw new BadRequestException(
        'C’est votre propre demande : les autres fidèles peuvent prier pour vous.',
      );
    }
    const created = await this.prisma.$transaction(async (tx) => {
      const inserted = await tx.prayerWallPrayer.createMany({
        data: [{ postId: id, userId: user.id }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return false;
      await tx.prayerWallPost.update({
        where: { id },
        data: { prayCount: { increment: 1 } },
      });
      return true;
    });
    const fresh = await this.prisma.prayerWallPost.findUniqueOrThrow({
      where: { id },
      select: { prayCount: true },
    });
    if (created) {
      this.notifier.wallPrayed(post.userId, {
        postId: id,
        prayCount: fresh.prayCount,
      });
    }
    return { prayed: true, prayCount: fresh.prayCount };
  }

  /** N'importe quel fidèle connecté peut signaler ; masquage à 3 signalements. */
  async report(user: AuthUser, id: string, dto: PrayerReportDto) {
    const post = await this.published(id);
    if (post.userId === user.id) {
      throw new BadRequestException(
        'Vous pouvez retirer votre propre publication à tout moment.',
      );
    }
    await this.prisma.prayerWallReport.createMany({
      data: [{ postId: id, userId: user.id, reason: dto.reason ?? null }],
      skipDuplicates: true,
    });
    const pending = await this.prisma.prayerWallReport.count({
      where: { postId: id, resolvedAt: null },
    });
    if (pending >= PRAYER_WALL_AUTO_HIDE_REPORTS) {
      await this.prisma.prayerWallPost.updateMany({
        where: { id, isHidden: false },
        data: {
          isHidden: true,
          hiddenByAdmin: false,
          hiddenReason: PRAYER_WALL_AUTO_HIDDEN_REASON,
          hiddenAt: new Date(),
        },
      });
    }
    return { reported: true };
  }

  /** L'auteur retire sa publication à tout moment (suppression réelle). */
  async remove(user: AuthUser, id: string) {
    const post = await this.prisma.prayerWallPost.findFirst({
      where: { id, userId: user.id },
      select: { id: true },
    });
    if (!post) throw new NotFoundException('Publication introuvable.');
    await this.prisma.prayerWallPost.delete({ where: { id } });
    return { deleted: true };
  }

  /** Mes publications, quel que soit leur statut. */
  async listMine(user: AuthUser, query: PrayerCursorDto, lang: AppLanguage) {
    const rows = await this.prisma.prayerWallPost.findMany({
      where: { userId: user.id },
      select: postSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((r) => ({
        ...this.publicPost(r, user, new Set(), lang),
        status: r.status,
        rejectionReason: r.rejectionReason,
        hidden: r.isHidden,
      })),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  // ── Modération par l'église ──

  private async adminOrg(user: AuthUser, organizationId: string) {
    const level = await this.access.assertAccess(user, organizationId);
    if (level !== 'ADMIN') {
      throw new ForbiddenException(
        'La validation du mur de prière est réservée au pasteur et aux administrateurs.',
      );
    }
  }

  /** Publications de l'église à valider (par défaut) : `{ items, nextCursor, counts }`. */
  async listForOrganization(
    user: AuthUser,
    organizationId: string,
    query: OrgWallQueryDto,
    lang: AppLanguage,
  ) {
    await this.adminOrg(user, organizationId);
    const base = { organizationId };
    const order = query.status === PrayerWallStatus.PENDING ? 'asc' : 'desc';
    const [rows, grouped] = await Promise.all([
      this.prisma.prayerWallPost.findMany({
        where: { ...base, status: query.status },
        select: postSelect,
        orderBy: [{ createdAt: order }, { id: order }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      this.prisma.prayerWallPost.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
      }),
    ]);
    const page = rows.slice(0, query.limit);
    const counts = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
    for (const g of grouped) counts[g.status] = g._count._all;
    return {
      items: page.map((r) => ({
        ...this.publicPost(r, undefined, new Set(), lang),
        status: r.status,
        rejectionReason: r.rejectionReason,
        hidden: r.isHidden,
        moderatedAt: r.moderatedAt,
      })),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
      counts,
    };
  }

  async pendingCount(user: AuthUser, organizationId: string) {
    await this.adminOrg(user, organizationId);
    return {
      pending: await this.prisma.prayerWallPost.count({
        where: { organizationId, status: PrayerWallStatus.PENDING },
      }),
    };
  }

  /** Approuver ou refuser (motif obligatoire) une publication de son église. */
  async moderate(user: AuthUser, id: string, dto: ModerateWallPostDto) {
    const post = await this.prisma.prayerWallPost.findUnique({
      where: { id },
      select: { id: true, organizationId: true },
    });
    if (!post) throw new NotFoundException('Publication introuvable.');
    await this.adminOrg(user, post.organizationId);
    if (dto.action === 'reject' && !dto.reason) {
      throw new BadRequestException('Indiquez le motif du refus.');
    }
    const status =
      dto.action === 'approve'
        ? PrayerWallStatus.APPROVED
        : PrayerWallStatus.REJECTED;
    await this.prisma.prayerWallPost.update({
      where: { id },
      data: {
        status,
        rejectionReason: dto.action === 'reject' ? dto.reason : null,
        moderatedById: user.id,
        moderatedAt: new Date(),
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: `prayer_wall.${dto.action}`,
      entityType: 'prayer_wall_post',
      entityId: id,
    });
    return { id, status };
  }

  // ── Super Admin : texte public uniquement ──

  private adminPost(
    r: Prisma.PrayerWallPostGetPayload<{ select: typeof adminSelect }>,
  ) {
    return {
      id: r.id,
      text: r.text,
      displayName: wallDisplayName(r.user.firstName, r.anonymous),
      organization: r.organization,
      status: r.status,
      prayCount: r.prayCount,
      createdAt: r.createdAt,
      hidden: {
        isHidden: r.isHidden,
        byAdmin: r.hiddenByAdmin,
        reason: r.hiddenReason,
        at: r.hiddenAt,
      },
      reports: {
        count: r.reports.length,
        notes: r.reports.flatMap((x) => (x.reason ? [x.reason] : [])),
      },
    };
  }

  /** File de modération : publications masquées (défaut) ou toutes les approuvées. */
  async adminList(query: AdminWallQueryDto) {
    const where: Prisma.PrayerWallPostWhereInput =
      query.scope === 'hidden'
        ? { isHidden: true }
        : { status: PrayerWallStatus.APPROVED };
    const [rows, total, hidden] = await Promise.all([
      this.prisma.prayerWallPost.findMany({
        where,
        select: adminSelect,
        orderBy: [
          { hiddenAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
        ],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.prayerWallPost.count({ where }),
      this.prisma.prayerWallPost.count({ where: { isHidden: true } }),
    ]);
    return {
      items: rows.map((r) => this.adminPost(r)),
      total,
      page: query.page,
      limit: query.limit,
      counts: { hidden },
    };
  }

  async adminSetVisibility(
    user: AuthUser,
    id: string,
    dto: AdminWallVisibilityDto,
  ) {
    if (dto.hidden && !dto.reason) {
      throw new BadRequestException('Indiquez le motif du masquage.');
    }
    const exists = await this.prisma.prayerWallPost.count({ where: { id } });
    if (!exists) throw new NotFoundException('Publication introuvable.');
    await this.prisma.$transaction(async (tx) => {
      await tx.prayerWallPost.update({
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
      // Décision prise : les signalements en attente sont traités
      await tx.prayerWallReport.updateMany({
        where: { postId: id, resolvedAt: null },
        data: { resolvedAt: new Date() },
      });
    });
    await this.audit.log({
      actorId: user.id,
      action: dto.hidden ? 'prayer_wall.hide' : 'prayer_wall.unhide',
      entityType: 'prayer_wall_post',
      entityId: id,
      data: dto.reason ? { reason: dto.reason } : undefined,
    });
    const row = await this.prisma.prayerWallPost.findUniqueOrThrow({
      where: { id },
      select: adminSelect,
    });
    return this.adminPost(row);
  }
}

const adminSelect = {
  id: true,
  text: true,
  anonymous: true,
  status: true,
  prayCount: true,
  isHidden: true,
  hiddenByAdmin: true,
  hiddenReason: true,
  hiddenAt: true,
  createdAt: true,
  user: { select: { firstName: true } },
  organization: { select: { id: true, name: true, slug: true } },
  reports: {
    where: { resolvedAt: null },
    select: { reason: true },
  },
} satisfies Prisma.PrayerWallPostSelect;

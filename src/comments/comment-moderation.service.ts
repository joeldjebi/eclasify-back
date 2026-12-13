import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { searchWords } from '../common/dto/sort-query';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  CommentReportReason,
  CommentStatus,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar } from '../users/user-avatar';
import { CommentAccess } from './comment-access';
import { commentAuthorName } from './comment-rules';
import { commentAuthorSelect } from './comments.service';
import {
  AdminModerationQueryDto,
  ModerateCommentDto,
  ModerationFilter,
  ModerationQueryDto,
} from './dto/comments.dto';

const pendingReports = { where: { resolvedAt: null } } as const;

const moderationSelect = {
  id: true,
  teachingId: true,
  parentId: true,
  body: true,
  status: true,
  hiddenReason: true,
  likeCount: true,
  replyCount: true,
  isPinned: true,
  createdAt: true,
  editedAt: true,
  updatedAt: true,
  user: { select: commentAuthorSelect },
  teaching: {
    select: {
      id: true,
      title: true,
      branchId: true,
      branch: {
        select: {
          name: true,
          organization: { select: { id: true, name: true } },
        },
      },
    },
  },
  reports: {
    ...pendingReports,
    select: { reason: true, note: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.CommentSelect;

type ModerationRow = Prisma.CommentGetPayload<{
  select: typeof moderationSelect;
}>;

/** Filtre d'onglet : visibles, masqués, ou signalements en attente (non supprimés). */
const filterWhere = (status: ModerationFilter): Prisma.CommentWhereInput =>
  status === 'REPORTED'
    ? {
        status: { not: CommentStatus.DELETED },
        reports: { some: { resolvedAt: null } },
      }
    : { status };

/** Modération des commentaires : back-office de l'église et console Super Admin. */
@Injectable()
export class CommentModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: CommentAccess,
    private readonly audit: AuditService,
  ) {}

  private async present(r: ModerationRow) {
    const author = await presentUserAvatar(this.storage, r.user);
    const reasons = Object.fromEntries(
      Object.values(CommentReportReason).map((reason) => [
        reason,
        r.reports.filter((x) => x.reason === reason).length,
      ]),
    ) as Record<CommentReportReason, number>;
    return {
      id: r.id,
      parentId: r.parentId,
      body: r.body,
      status: r.status,
      hiddenReason: r.hiddenReason,
      likeCount: r.likeCount,
      replyCount: r.replyCount,
      isPinned: r.isPinned,
      createdAt: r.createdAt,
      editedAt: r.editedAt,
      updatedAt: r.updatedAt,
      author: {
        id: author.id,
        name: commentAuthorName(author, true),
        avatarUrl: author.avatarUrl,
      },
      teaching: { id: r.teaching.id, title: r.teaching.title },
      branch: { id: r.teaching.branchId, name: r.teaching.branch.name },
      organization: r.teaching.branch.organization,
      reports: {
        /** Signalements en attente */
        count: r.reports.length,
        reasons,
        /** Précisions laissées par les fidèles (les plus récentes d'abord) */
        notes: r.reports.flatMap((x) => (x.note ? [x.note] : [])).slice(0, 10),
        lastReportedAt: r.reports[0]?.createdAt ?? null,
      },
    };
  }

  private async listWhere(
    scope: Prisma.CommentWhereInput,
    query: ModerationQueryDto,
  ) {
    const base: Prisma.CommentWhereInput = {
      AND: [
        scope,
        query.teachingId ? { teachingId: query.teachingId } : {},
        query.branchId ? { teaching: { branchId: query.branchId } } : {},
        ...searchWords(query.search).map((w) => ({
          OR: [
            { body: { contains: w, mode: 'insensitive' as const } },
            {
              teaching: {
                title: { contains: w, mode: 'insensitive' as const },
              },
            },
          ],
        })),
      ],
    };
    const where: Prisma.CommentWhereInput = {
      AND: [base, filterWhere(query.status)],
    };
    const count = (status: ModerationFilter) =>
      this.prisma.comment.count({
        where: { AND: [base, filterWhere(status)] },
      });
    const [rows, total, visible, hidden, reported] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        select: moderationSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.comment.count({ where }),
      count('VISIBLE'),
      count('HIDDEN'),
      count('REPORTED'),
    ]);
    return {
      items: await Promise.all(rows.map((r) => this.present(r))),
      total,
      page: query.page,
      limit: query.limit,
      /** Effectifs des trois onglets (mêmes filtres d'enseignement) */
      counts: { VISIBLE: visible, HIDDEN: hidden, REPORTED: reported },
    };
  }

  /** Commentaires des branches que l'utilisateur peut modérer dans l'organisation. */
  async listForOrganization(
    user: AuthUser,
    organizationId: string,
    query: ModerationQueryDto,
  ) {
    const branchIds = await this.access.moderatedBranchIds(
      user,
      organizationId,
    );
    if (branchIds.length === 0) {
      if (user.isSuperAdmin) {
        throw new NotFoundException('Organisation introuvable.');
      }
      throw new ForbiddenException(
        "Vous n'avez pas le droit de modérer les commentaires de cette organisation.",
      );
    }
    return this.listWhere({ teaching: { branchId: { in: branchIds } } }, query);
  }

  /** Super Admin : tous les ministères (signalements en attente par défaut). */
  listAll(query: AdminModerationQueryDto) {
    return this.listWhere(
      query.organizationId
        ? { teaching: { branch: { organizationId: query.organizationId } } }
        : {},
      query,
    );
  }

  /** Masquer, réafficher, épingler, désépingler ou ignorer les signalements. */
  async moderate(user: AuthUser, id: string, dto: ModerateCommentDto) {
    const comment = await this.prisma.comment.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        parentId: true,
        teachingId: true,
        isPinned: true,
        teaching: { select: { branchId: true } },
      },
    });
    if (!comment || comment.status === CommentStatus.DELETED) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    if (!(await this.access.canModerate(user, comment.teaching.branchId))) {
      throw new ForbiddenException(
        "Vous n'avez pas le droit de modérer ce commentaire.",
      );
    }
    await this.prisma.$transaction(async (tx) => {
      switch (dto.action) {
        case 'hide':
          await tx.comment.update({
            where: { id },
            data: {
              status: CommentStatus.HIDDEN,
              hiddenReason: dto.reason ?? null,
              isPinned: false,
            },
          });
          await this.access.resolveReports(tx, id);
          await this.access.refreshReplyCount(tx, comment.parentId);
          break;
        case 'unhide':
          if (comment.status !== CommentStatus.HIDDEN) {
            throw new BadRequestException("Ce commentaire n'est pas masqué.");
          }
          await tx.comment.update({
            where: { id },
            data: { status: CommentStatus.VISIBLE, hiddenReason: null },
          });
          await this.access.resolveReports(tx, id);
          await this.access.refreshReplyCount(tx, comment.parentId);
          break;
        case 'pin':
          if (comment.parentId) {
            throw new BadRequestException(
              'Seul un commentaire principal peut être épinglé.',
            );
          }
          if (comment.status !== CommentStatus.VISIBLE) {
            throw new BadRequestException(
              'Un commentaire masqué ne peut pas être épinglé.',
            );
          }
          // Un seul commentaire épinglé par enseignement
          await tx.comment.updateMany({
            where: {
              teachingId: comment.teachingId,
              isPinned: true,
              id: { not: id },
            },
            data: { isPinned: false },
          });
          await tx.comment.update({ where: { id }, data: { isPinned: true } });
          break;
        case 'unpin':
          await tx.comment.update({ where: { id }, data: { isPinned: false } });
          break;
        case 'dismiss':
          await this.access.resolveReports(tx, id);
          break;
      }
    });
    await this.audit.log({
      actorId: user.id,
      action: `comment.${dto.action}`,
      entityType: 'comment',
      entityId: id,
      data: {
        teachingId: comment.teachingId,
        ...(dto.reason ? { reason: dto.reason } : {}),
      },
    });
    const row = await this.prisma.comment.findUniqueOrThrow({
      where: { id },
      select: moderationSelect,
    });
    return this.present(row);
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { paginate } from '../common/dto/pagination-query.dto';
import { CommentStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import { CommentAccess, TeachingContext } from './comment-access';
import {
  AUTO_HIDDEN_REASON,
  COMMENT_AUTO_HIDE_REPORTS,
  COMMENT_DUPLICATE_WINDOW_MS,
  COMMENT_EDIT_WINDOW_MS,
  COMMENT_MAX_LINKS,
  COMMENT_RATE_LIMITS,
  commentAuthorName,
  countLinks,
  DELETED_COMMENT_BODY,
} from './comment-rules';
import {
  CommentsQueryDto,
  CreateCommentDto,
  RepliesQueryDto,
  ReportCommentDto,
  UpdateCommentDto,
} from './dto/comments.dto';

export const commentAuthorSelect = {
  id: true,
  firstName: true,
  lastName: true,
  ...userAvatarSelect,
} satisfies Prisma.UserSelect;

const commentSelect = {
  id: true,
  teachingId: true,
  parentId: true,
  userId: true,
  body: true,
  status: true,
  likeCount: true,
  replyCount: true,
  isPinned: true,
  createdAt: true,
  editedAt: true,
  user: { select: commentAuthorSelect },
} satisfies Prisma.CommentSelect;

type CommentRow = Prisma.CommentGetPayload<{ select: typeof commentSelect }>;

export type CommentBadge = 'PREACHER' | 'CHURCH_STAFF';

/** Commentaires des fidèles sur les enseignements (app mobile). */
@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly access: CommentAccess,
    private readonly audit: AuditService,
  ) {}

  // ── Présentation ────────────────────────────

  /** Badges des auteurs : PREACHER (prédicateur de l'enseignement), CHURCH_STAFF (rôle dans l'église). */
  private async badges(ctx: TeachingContext, userIds: string[]) {
    const ids = [...new Set(userIds)];
    const staff = ids.length
      ? await this.prisma.branchRole.findMany({
          where: {
            userId: { in: ids },
            role: { not: 'PRAYER_TEAM' },
            branch: { organizationId: ctx.organizationId },
          },
          select: { userId: true },
          distinct: ['userId'],
        })
      : [];
    const staffIds = new Set(staff.map((s) => s.userId));
    return (userId: string): CommentBadge | null =>
      userId === ctx.preacherId
        ? 'PREACHER'
        : staffIds.has(userId)
          ? 'CHURCH_STAFF'
          : null;
  }

  private async likedSet(viewerId: string | undefined, ids: string[]) {
    if (!viewerId || ids.length === 0) return new Set<string>();
    const rows = await this.prisma.commentLike.findMany({
      where: { userId: viewerId, commentId: { in: ids } },
      select: { commentId: true },
    });
    return new Set(rows.map((r) => r.commentId));
  }

  /**
   * Présentation publique. Un commentaire supprimé (gardé parce qu'il a des réponses) n'expose
   * ni son texte ni son auteur : body = « Commentaire supprimé », author = null, isDeleted = true.
   */
  private async present(
    rows: CommentRow[],
    ctx: TeachingContext,
    viewer: AuthUser | undefined,
  ) {
    const [badgeOf, liked, canModerate] = await Promise.all([
      this.badges(
        ctx,
        rows.map((r) => r.userId),
      ),
      this.likedSet(
        viewer?.id,
        rows.map((r) => r.id),
      ),
      this.access.canModerate(viewer, ctx.branchId),
    ]);
    const now = Date.now();
    return Promise.all(
      rows.map(async (r) => {
        const isDeleted = r.status === CommentStatus.DELETED;
        const isMine = !isDeleted && !!viewer && r.userId === viewer.id;
        const badge = badgeOf(r.userId);
        const author = isDeleted
          ? null
          : await presentUserAvatar(this.storage, r.user).then((u) => ({
              id: u.id,
              name: commentAuthorName(u, badge !== null),
              avatarUrl: u.avatarUrl,
              badge,
            }));
        return {
          id: r.id,
          teachingId: r.teachingId,
          parentId: r.parentId,
          body: isDeleted ? DELETED_COMMENT_BODY : r.body,
          createdAt: r.createdAt,
          editedAt: isDeleted ? null : r.editedAt,
          likeCount: r.likeCount,
          likedByMe: liked.has(r.id),
          replyCount: r.replyCount,
          isPinned: r.isPinned,
          isDeleted,
          author,
          isMine,
          canEdit:
            isMine &&
            r.status === CommentStatus.VISIBLE &&
            now - r.createdAt.getTime() < COMMENT_EDIT_WINDOW_MS,
          canDelete: !isDeleted && (isMine || canModerate),
        };
      }),
    );
  }

  private async presentOne(id: string, ctx: TeachingContext, viewer: AuthUser) {
    const row = await this.prisma.comment.findUniqueOrThrow({
      where: { id },
      select: commentSelect,
    });
    const [item] = await this.present([row], ctx, viewer);
    return item;
  }

  // ── Lecture (catalogue public) ──────────────

  /** Commentaires principaux d'un enseignement visible (vide si les commentaires sont désactivés). */
  async list(teachingId: string, query: CommentsQueryDto, viewer?: AuthUser) {
    const ctx = await this.access.teaching(teachingId);
    const base = { page: query.page, limit: query.limit };
    if (!ctx.commentsEnabled) {
      return { items: [], total: 0, ...base, commentsEnabled: false };
    }
    const where: Prisma.CommentWhereInput = {
      teachingId,
      parentId: null,
      OR: [
        { status: CommentStatus.VISIBLE },
        // Supprimé mais avec des réponses visibles : affiché comme « Commentaire supprimé »
        { status: CommentStatus.DELETED, replyCount: { gt: 0 } },
      ],
    };
    const orderBy: Prisma.CommentOrderByWithRelationInput[] =
      query.sort === 'recent'
        ? [{ createdAt: 'desc' }, { id: 'asc' }]
        : [
            { isPinned: 'desc' },
            { likeCount: 'desc' },
            { createdAt: 'desc' },
            { id: 'asc' },
          ];
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.comment.findMany({
        where,
        select: commentSelect,
        orderBy,
        ...paginate(query),
      }),
      this.prisma.comment.count({ where }),
    ]);
    return {
      items: await this.present(rows, ctx, viewer),
      total,
      ...base,
      commentsEnabled: true,
    };
  }

  /** Réponses visibles d'un commentaire principal, de la plus ancienne à la plus récente. */
  async replies(commentId: string, query: RepliesQueryDto, viewer?: AuthUser) {
    const parent = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: { parentId: true, status: true, teachingId: true },
    });
    if (
      !parent ||
      parent.parentId !== null ||
      parent.status === CommentStatus.HIDDEN
    ) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    const ctx = await this.access.teaching(parent.teachingId);
    if (!ctx.commentsEnabled) {
      return { items: [], total: 0, page: query.page, limit: query.limit };
    }
    const where: Prisma.CommentWhereInput = {
      parentId: commentId,
      status: CommentStatus.VISIBLE,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.comment.findMany({
        where,
        select: commentSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.comment.count({ where }),
    ]);
    return {
      items: await this.present(rows, ctx, viewer),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  // ── Écriture (fidèle connecté) ──────────────

  private checkLinks(body: string) {
    if (countLinks(body) > COMMENT_MAX_LINKS) {
      throw new BadRequestException(
        `${COMMENT_MAX_LINKS} liens au maximum par commentaire.`,
      );
    }
  }

  /** Limites de publication par fidèle (5 par minute, 30 par heure) et doublons récents. */
  private async checkFlood(userId: string, teachingId: string, body: string) {
    const now = Date.now();
    const duplicate = await this.prisma.comment.count({
      where: {
        userId,
        teachingId,
        body,
        status: { not: CommentStatus.DELETED },
        createdAt: { gte: new Date(now - COMMENT_DUPLICATE_WINDOW_MS) },
      },
    });
    if (duplicate) {
      throw new ConflictException('Vous venez déjà de publier ce commentaire.');
    }
    for (const limit of COMMENT_RATE_LIMITS) {
      const recent = await this.prisma.comment.count({
        where: { userId, createdAt: { gte: new Date(now - limit.windowMs) } },
      });
      if (recent >= limit.max) {
        throw new HttpException(
          `Trop de commentaires : ${limit.max} par ${limit.label} au maximum. Réessayez plus tard.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  /** Publier un commentaire ou une réponse (rattachée au commentaire principal). */
  async create(user: AuthUser, teachingId: string, dto: CreateCommentDto) {
    const ctx = await this.access.teaching(teachingId);
    if (!ctx.commentsEnabled) {
      throw new ForbiddenException(
        'Les commentaires sont désactivés pour cet enseignement.',
      );
    }
    this.checkLinks(dto.body);
    let parentId: string | null = null;
    if (dto.parentId) {
      const target = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, teachingId },
        select: { id: true, parentId: true },
      });
      if (!target) throw new NotFoundException('Commentaire introuvable.');
      // Un seul niveau de réponses : une réponse à une réponse va sous le commentaire principal
      parentId = target.parentId ?? target.id;
      const parent = await this.prisma.comment.findUniqueOrThrow({
        where: { id: parentId },
        select: { status: true },
      });
      if (parent.status !== CommentStatus.VISIBLE) {
        throw new BadRequestException(
          'Ce commentaire ne peut plus recevoir de réponses.',
        );
      }
    }
    await this.checkFlood(user.id, teachingId, dto.body);
    const created = await this.prisma.$transaction(async (tx) => {
      const c = await tx.comment.create({
        data: { teachingId, userId: user.id, parentId, body: dto.body },
        select: { id: true },
      });
      await this.access.refreshReplyCount(tx, parentId);
      return c;
    });
    return this.presentOne(created.id, ctx, user);
  }

  /** Modifier son commentaire dans les 15 minutes qui suivent sa publication. */
  async update(user: AuthUser, id: string, dto: UpdateCommentDto) {
    const comment = await this.prisma.comment.findUnique({
      where: { id },
      select: {
        userId: true,
        status: true,
        createdAt: true,
        teachingId: true,
        body: true,
      },
    });
    if (!comment || comment.status === CommentStatus.DELETED) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    if (comment.userId !== user.id) {
      throw new ForbiddenException(
        "Seul l'auteur peut modifier ce commentaire.",
      );
    }
    if (comment.status === CommentStatus.HIDDEN) {
      throw new ForbiddenException(
        'Ce commentaire a été masqué par la modération.',
      );
    }
    if (Date.now() - comment.createdAt.getTime() >= COMMENT_EDIT_WINDOW_MS) {
      throw new ForbiddenException(
        'Un commentaire ne peut être modifié que dans les 15 minutes qui suivent sa publication.',
      );
    }
    const ctx = await this.access.teaching(comment.teachingId);
    this.checkLinks(dto.body);
    if (dto.body !== comment.body) {
      await this.prisma.comment.update({
        where: { id },
        data: { body: dto.body, editedAt: new Date() },
      });
    }
    return this.presentOne(id, ctx, user);
  }

  /** Supprimer : l'auteur, la modération de l'église ou le Super Admin. */
  async remove(user: AuthUser, id: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id },
      select: {
        userId: true,
        status: true,
        parentId: true,
        teachingId: true,
        teaching: { select: { branchId: true } },
      },
    });
    if (!comment || comment.status === CommentStatus.DELETED) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    const isAuthor = comment.userId === user.id;
    if (
      !isAuthor &&
      !(await this.access.canModerate(user, comment.teaching.branchId))
    ) {
      throw new ForbiddenException(
        "Vous n'avez pas le droit de supprimer ce commentaire.",
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.comment.update({
        where: { id },
        data: { status: CommentStatus.DELETED, isPinned: false },
      });
      await this.access.resolveReports(tx, id);
      await this.access.refreshReplyCount(tx, comment.parentId);
    });
    if (!isAuthor) {
      await this.audit.log({
        actorId: user.id,
        action: 'comment.delete',
        entityType: 'comment',
        entityId: id,
        data: { teachingId: comment.teachingId },
      });
    }
    return { id, deleted: true };
  }

  // ── J'aime et signalements ──────────────────

  private async likeState(userId: string, commentId: string) {
    const [row, mine] = await Promise.all([
      this.prisma.comment.findUniqueOrThrow({
        where: { id: commentId },
        select: { likeCount: true },
      }),
      this.prisma.commentLike.count({ where: { userId, commentId } }),
    ]);
    return { commentId, likedByMe: mine > 0, likeCount: row.likeCount };
  }

  /** Commentaire visible d'un enseignement visible ; 404 sinon. */
  private async visibleComment(id: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        status: true,
        parentId: true,
        teachingId: true,
      },
    });
    if (!comment || comment.status !== CommentStatus.VISIBLE) {
      throw new NotFoundException('Commentaire introuvable.');
    }
    await this.access.teaching(comment.teachingId);
    return comment;
  }

  /** Aimer un commentaire (idempotent). */
  async like(user: AuthUser, commentId: string) {
    await this.visibleComment(commentId);
    await this.prisma.$transaction(async (tx) => {
      await tx.commentLike.createMany({
        data: [{ userId: user.id, commentId }],
        skipDuplicates: true,
      });
      await this.access.refreshLikeCount(tx, commentId);
    });
    return this.likeState(user.id, commentId);
  }

  /** Ne plus aimer (idempotent). */
  async unlike(user: AuthUser, commentId: string) {
    const exists = await this.prisma.comment.count({
      where: { id: commentId },
    });
    if (!exists) throw new NotFoundException('Commentaire introuvable.');
    await this.prisma.$transaction(async (tx) => {
      await tx.commentLike.deleteMany({
        where: { userId: user.id, commentId },
      });
      await this.access.refreshLikeCount(tx, commentId);
    });
    return this.likeState(user.id, commentId);
  }

  /**
   * Signaler un commentaire (un signalement par fidèle, idempotent). À partir de 3 signalements
   * distincts en attente, le commentaire est masqué automatiquement jusqu'à vérification.
   */
  async report(user: AuthUser, commentId: string, dto: ReportCommentDto) {
    const comment = await this.visibleComment(commentId);
    if (comment.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas signaler votre propre commentaire.',
      );
    }
    const autoHidden = await this.prisma.$transaction(async (tx) => {
      await tx.commentReport.createMany({
        data: [
          {
            userId: user.id,
            commentId,
            reason: dto.reason,
            note: dto.note ?? null,
          },
        ],
        skipDuplicates: true,
      });
      const pending = await tx.commentReport.count({
        where: { commentId, resolvedAt: null },
      });
      if (pending < COMMENT_AUTO_HIDE_REPORTS) return false;
      const { count } = await tx.comment.updateMany({
        where: { id: commentId, status: CommentStatus.VISIBLE },
        data: {
          status: CommentStatus.HIDDEN,
          hiddenReason: AUTO_HIDDEN_REASON,
          isPinned: false,
        },
      });
      await this.access.refreshReplyCount(tx, comment.parentId);
      return count > 0;
    });
    if (autoHidden) {
      await this.audit.log({
        action: 'comment.auto_hide',
        entityType: 'comment',
        entityId: commentId,
        data: { teachingId: comment.teachingId },
      });
    }
    return { commentId, reported: true };
  }
}

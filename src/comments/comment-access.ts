import { Injectable, NotFoundException } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { Prisma } from '../generated/prisma/client';
import { PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';

/** Enseignement d'un commentaire : de quoi décider des badges et des droits. */
export type TeachingContext = {
  id: string;
  title: string;
  preacherId: string;
  branchId: string;
  organizationId: string;
  commentsEnabled: boolean;
};

const teachingContextSelect = {
  id: true,
  title: true,
  preacherId: true,
  branchId: true,
  commentsEnabled: true,
  branch: { select: { organizationId: true } },
} satisfies Prisma.TeachingSelect;

/** Accès partagé par les services de commentaires et de modération. */
@Injectable()
export class CommentAccess {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /** Enseignement (visible dans le catalogue si `visibleOnly`) ; 404 sinon. */
  async teaching(id: string, visibleOnly = true): Promise<TeachingContext> {
    const row = await this.prisma.teaching.findFirst({
      where: visibleOnly ? { AND: [visibleTeaching(), { id }] } : { id },
      select: teachingContextSelect,
    });
    if (!row) throw new NotFoundException('Enseignement introuvable.');
    const { branch, ...rest } = row;
    return { ...rest, organizationId: branch.organizationId };
  }

  /**
   * Droit de modération sur les commentaires d'un enseignement : Super Admin, ou rôle permettant
   * de publier sur la branche de l'enseignement (ORG_ADMIN, BRANCH_ADMIN, PREACHER, hérités des ancêtres),
   * ou serviteur de Dieu propriétaire de la chaîne.
   */
  async canModerate(
    user: AuthUser | undefined,
    branchId: string,
  ): Promise<boolean> {
    if (!user) return false;
    if (user.isSuperAdmin) return true;
    const roles = await this.access.rolesOnBranch(user.id, branchId);
    if (roles.some((r) => PUBLISHER_ROLES.includes(r))) return true;
    // Le serviteur de Dieu propriétaire de la chaîne (il n'y a pas de rôle de branche)
    const ownsChannel = await this.prisma.servantProfile.count({
      where: {
        userId: user.id,
        channelOrganization: { branches: { some: { id: branchId } } },
      },
    });
    return ownsChannel > 0;
  }

  /** Branches d'une organisation que l'utilisateur peut modérer (toutes pour le Super Admin). */
  async moderatedBranchIds(
    user: AuthUser,
    organizationId: string,
  ): Promise<string[]> {
    if (user.isSuperAdmin) {
      const rows = await this.prisma.branch.findMany({
        where: { organizationId },
        select: { id: true },
      });
      return rows.map((r) => r.id);
    }
    const roles = await this.prisma.branchRole.findMany({
      where: {
        userId: user.id,
        role: { in: PUBLISHER_ROLES },
        branch: { organizationId },
      },
      select: { branchId: true },
    });
    return this.access.descendantIds([
      ...new Set(roles.map((r) => r.branchId)),
    ]);
  }

  /** Recalcule le nombre de réponses visibles d'un commentaire principal. */
  async refreshReplyCount(
    tx: Prisma.TransactionClient,
    parentId: string | null,
  ) {
    if (!parentId) return;
    await tx.$executeRaw`
      UPDATE comments SET reply_count = (
        SELECT COUNT(*)::int FROM comments r
        WHERE r.parent_id = ${parentId}::uuid AND r.status = 'VISIBLE'
      ) WHERE id = ${parentId}::uuid`;
  }

  /** Recalcule le nombre de J'aime d'un commentaire. */
  async refreshLikeCount(tx: Prisma.TransactionClient, commentId: string) {
    await tx.$executeRaw`
      UPDATE comments SET like_count = (
        SELECT COUNT(*)::int FROM comment_likes l WHERE l.comment_id = ${commentId}::uuid
      ) WHERE id = ${commentId}::uuid`;
  }

  /** Marque comme traités les signalements en attente d'un commentaire. */
  resolveReports(tx: Prisma.TransactionClient, commentId: string) {
    return tx.commentReport.updateMany({
      where: { commentId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }
}

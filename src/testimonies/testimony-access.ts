import { Injectable, NotFoundException } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { BranchRoleType, Prisma } from '../generated/prisma/client';
import { PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';

export type ImpactTeachingContext = {
  id: string;
  preacherId: string;
  branchId: string;
  organizationId: string;
  /** Série ou podcast dont ce message est un épisode */
  seriesId: string | null;
};

/** Accès partagé : prédication, équipe de l'église, droits de modération. */
@Injectable()
export class TestimonyAccess {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /** Prédication (visible dans le catalogue si `visibleOnly`) ; 404 sinon. */
  async teaching(
    id: string,
    visibleOnly = true,
  ): Promise<ImpactTeachingContext> {
    const row = await this.prisma.teaching.findFirst({
      where: visibleOnly ? { AND: [visibleTeaching(), { id }] } : { id },
      select: {
        id: true,
        preacherId: true,
        branchId: true,
        seriesId: true,
        branch: { select: { organizationId: true } },
      },
    });
    if (!row) throw new NotFoundException('Prédication introuvable.');
    return {
      id: row.id,
      preacherId: row.preacherId,
      branchId: row.branchId,
      seriesId: row.seriesId,
      organizationId: row.branch.organizationId,
    };
  }

  /** L'utilisateur fait partie de l'équipe de l'église (un rôle quel qu'il soit, ou prédicateur). */
  async isStaff(userId: string, ctx: ImpactTeachingContext): Promise<boolean> {
    if (ctx.preacherId === userId) return true;
    const n = await this.prisma.branchRole.count({
      where: {
        userId,
        role: { not: BranchRoleType.PRAYER_TEAM },
        branch: { organizationId: ctx.organizationId },
      },
    });
    return n > 0;
  }

  /**
   * Droit de modération des témoignages d'une prédication : Super Admin, ou rôle permettant de
   * publier sur sa branche (ORG_ADMIN, BRANCH_ADMIN, PREACHER, hérités des branches parentes).
   */
  async canModerate(user: AuthUser | undefined, branchId: string) {
    if (!user) return false;
    if (user.isSuperAdmin) return true;
    const roles = await this.access.rolesOnBranch(user.id, branchId);
    return roles.some((r) => PUBLISHER_ROLES.includes(r));
  }

  /** Un rôle quelconque sur la branche (statistiques de la fiche d'une prédication). */
  async canViewStats(user: AuthUser, branchId: string) {
    if (user.isSuperAdmin) return true;
    const roles = await this.access.rolesOnBranch(user.id, branchId);
    return roles.some((r) => r !== BranchRoleType.PRAYER_TEAM);
  }

  /** Branches d'une organisation dont l'utilisateur modère les témoignages. */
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

  /** Marque comme traités les signalements en attente d'un témoignage. */
  resolveReports(tx: Prisma.TransactionClient, testimonyId: string) {
    return tx.testimonyReport.updateMany({
      where: { testimonyId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }
}

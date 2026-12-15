import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BranchRoleType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const ALL_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
  BranchRoleType.PREACHER,
  BranchRoleType.TREASURER,
];

/**
 * Contrôle d'accès par branche.
 * Un rôle tenu sur une branche s'applique à cette branche et à toutes ses descendantes.
 * ORG_ADMIN est tenu sur l'église mère : il couvre donc toute l'organisation.
 */
@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Identifiants de la branche et de tous ses ancêtres, jusqu'à l'église mère. */
  async ancestorIds(branchId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE chain AS (
        SELECT id, parent_id FROM branches WHERE id = ${branchId}::uuid
        UNION ALL
        SELECT b.id, b.parent_id FROM branches b JOIN chain c ON b.id = c.parent_id
      )
      SELECT id::text AS id FROM chain`;
    return rows.map((r) => r.id);
  }

  /** Identifiants des branches données et de toutes leurs descendantes. */
  async descendantIds(branchIds: string[]): Promise<string[]> {
    if (branchIds.length === 0) return [];
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE tree AS (
        SELECT id FROM branches WHERE id = ANY(${branchIds}::uuid[])
        UNION
        SELECT b.id FROM branches b JOIN tree t ON b.parent_id = t.id
      )
      SELECT id::text AS id FROM tree`;
    return rows.map((r) => r.id);
  }

  /** Rôles effectifs de l'utilisateur sur une branche (directs ou hérités des ancêtres). */
  async rolesOnBranch(
    userId: string,
    branchId: string,
  ): Promise<BranchRoleType[]> {
    const ancestors = await this.ancestorIds(branchId);
    if (ancestors.length === 0)
      throw new NotFoundException('Branche introuvable.');
    const roles = await this.prisma.branchRole.findMany({
      where: { userId, branchId: { in: ancestors } },
      select: { role: true },
    });
    return [...new Set(roles.map((r) => r.role))];
  }

  /** Lève 403 si l'utilisateur n'a aucun des rôles demandés sur la branche. */
  async assertBranchRole(
    userId: string,
    branchId: string,
    allowed: BranchRoleType[],
  ): Promise<BranchRoleType[]> {
    const roles = await this.rolesOnBranch(userId, branchId);
    if (!roles.some((r) => allowed.includes(r))) {
      throw new ForbiddenException(
        "Vous n'avez pas les droits sur cette branche.",
      );
    }
    return roles;
  }

  /** Église mère (branche racine) d'une organisation. */
  async mainBranch(organizationId: string) {
    const main = await this.prisma.branch.findFirst({
      where: { organizationId, parentId: null },
    });
    if (!main) throw new NotFoundException('Organisation introuvable.');
    return main;
  }

  /** Lève 403 si l'utilisateur n'a aucun des rôles demandés au niveau de l'église mère. */
  async assertOrgRole(
    userId: string,
    organizationId: string,
    allowed: BranchRoleType[],
  ) {
    const main = await this.mainBranch(organizationId);
    return this.assertBranchRole(userId, main.id, allowed);
  }

  /** Branches de l'organisation accessibles à l'utilisateur (ses branches et leurs descendantes). */
  async accessibleBranchIds(
    userId: string,
    organizationId: string,
  ): Promise<string[]> {
    // L'équipe de prière n'a accès qu'aux demandes de prière : aucune branche ne lui est ouverte
    const roles = await this.prisma.branchRole.findMany({
      where: {
        userId,
        role: { not: BranchRoleType.PRAYER_TEAM },
        branch: { organizationId },
      },
      select: { branchId: true },
    });
    return this.descendantIds([...new Set(roles.map((r) => r.branchId))]);
  }
}

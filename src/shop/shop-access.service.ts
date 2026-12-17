import { ForbiddenException, Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { BranchRoleType } from '../generated/prisma/client';
import { OrgSeedsService } from '../payments/org-seeds.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Droits de la boutique côté ministère.
 *  - Catalogue (créer, modifier, publier) : ORG_ADMIN du ministère.
 *  - Stock : ORG_ADMIN (toutes les branches) et BRANCH_ADMIN (ses branches et leurs descendantes).
 *  - Commandes et retrait au comptoir : ORG_ADMIN, BRANCH_ADMIN, TREASURER, sur leurs branches
 *    (même règle que les semences : OrgSeedsService.branchIds).
 */
@Injectable()
export class ShopAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly orgSeeds: OrgSeedsService,
  ) {}

  /** Catalogue : écriture réservée à l'administrateur du ministère. */
  async assertCatalogAdmin(user: AuthUser, organizationId: string) {
    await this.access.assertOrgRole(user.id, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
  }

  /** Catalogue : lecture pour ORG_ADMIN et BRANCH_ADMIN du ministère. */
  async assertCatalogReader(user: AuthUser, organizationId: string) {
    const count = await this.prisma.branchRole.count({
      where: {
        userId: user.id,
        role: { in: [BranchRoleType.ORG_ADMIN, BranchRoleType.BRANCH_ADMIN] },
        branch: { organizationId },
      },
    });
    if (count === 0) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur la boutique de cette église.',
      );
    }
  }

  /** Branches dont l'utilisateur gère le stock. */
  async stockBranchIds(
    user: AuthUser,
    organizationId: string,
  ): Promise<string[]> {
    const isOrgAdmin =
      (await this.prisma.branchRole.count({
        where: {
          userId: user.id,
          role: BranchRoleType.ORG_ADMIN,
          branch: { organizationId },
        },
      })) > 0;
    if (isOrgAdmin) {
      const all = await this.prisma.branch.findMany({
        where: { organizationId },
        select: { id: true },
      });
      return all.map((b) => b.id);
    }
    const roles = await this.prisma.branchRole.findMany({
      where: {
        userId: user.id,
        role: BranchRoleType.BRANCH_ADMIN,
        branch: { organizationId },
      },
      select: { branchId: true },
    });
    if (roles.length === 0) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur le stock de cette église.',
      );
    }
    return this.access.descendantIds([
      ...new Set(roles.map((r) => r.branchId)),
    ]);
  }

  /** Branches dont l'utilisateur voit et traite les commandes. */
  async orderBranchIds(
    user: AuthUser,
    organizationId: string,
  ): Promise<string[]> {
    try {
      return await this.orgSeeds.branchIds(user, organizationId);
    } catch (error) {
      if (error instanceof ForbiddenException) {
        throw new ForbiddenException(
          'Vous n’avez pas les droits sur les commandes de cette église.',
        );
      }
      throw error;
    }
  }
}

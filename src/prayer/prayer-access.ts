import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuthUser } from '../common/decorators/current-user.decorator';
import {
  BranchRoleType,
  OrganizationKind,
  PrayerVisibility,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Rôles qui lisent toutes les demandes (le pasteur et les administrateurs). */
export const PRAYER_ADMIN_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
];

export type PrayerAccessLevel = 'ADMIN' | 'TEAM' | 'NONE';

/**
 * Droits de lecture des demandes de prière d'une église.
 * Le Super Admin n'a jamais accès au contenu des demandes privées (il ne reçoit que des
 * statistiques) ; les rôles ne sont pas hérités d'une église à l'autre.
 */
@Injectable()
export class PrayerAccess {
  constructor(private readonly prisma: PrismaService) {}

  /** Niveau de l'utilisateur dans l'église : ADMIN (tout), TEAM (PRAYER_TEAM seulement) ou NONE. */
  async level(
    user: AuthUser,
    organizationId: string,
  ): Promise<PrayerAccessLevel> {
    if (user.isSuperAdmin) return 'NONE';
    const roles = await this.prisma.branchRole.findMany({
      where: { userId: user.id, branch: { organizationId } },
      select: { role: true },
    });
    if (roles.some((r) => PRAYER_ADMIN_ROLES.includes(r.role))) return 'ADMIN';
    if (roles.some((r) => r.role === BranchRoleType.PRAYER_TEAM)) return 'TEAM';
    return 'NONE';
  }

  /** Lève 403 sans droit sur l'église (rôle absent, ou Super Admin). */
  async assertAccess(
    user: AuthUser,
    organizationId: string,
  ): Promise<Exclude<PrayerAccessLevel, 'NONE'>> {
    const level = await this.level(user, organizationId);
    if (level === 'NONE') {
      throw new ForbiddenException(
        'Les demandes de prière sont réservées à l’équipe autorisée de cette église.',
      );
    }
    return level;
  }

  /** Vrai si ce niveau peut lire une demande de cette visibilité. */
  canRead(level: PrayerAccessLevel, visibility: PrayerVisibility): boolean {
    if (level === 'ADMIN') return true;
    return level === 'TEAM' && visibility === PrayerVisibility.PRAYER_TEAM;
  }

  /** Visibilités lisibles pour ce niveau (filtre des listes). */
  visibilities(level: Exclude<PrayerAccessLevel, 'NONE'>): PrayerVisibility[] {
    return level === 'ADMIN'
      ? [PrayerVisibility.PASTOR_ONLY, PrayerVisibility.PRAYER_TEAM]
      : [PrayerVisibility.PRAYER_TEAM];
  }

  /** Identifiants des membres qui lisent une demande de cette visibilité (notifications). */
  async readerIds(
    organizationId: string,
    visibility: PrayerVisibility,
  ): Promise<string[]> {
    const roles: BranchRoleType[] =
      visibility === PrayerVisibility.PRAYER_TEAM
        ? [...PRAYER_ADMIN_ROLES, BranchRoleType.PRAYER_TEAM]
        : PRAYER_ADMIN_ROLES;
    const rows = await this.prisma.branchRole.findMany({
      where: {
        role: { in: roles },
        branch: { organizationId },
        user: { isSuperAdmin: false },
      },
      select: { userId: true },
      distinct: ['userId'],
    });
    return rows.map((r) => r.userId);
  }

  /** Église vérifiée (destinataire possible) ; sinon null. */
  verifiedOrganization(organizationId: string) {
    return this.prisma.organization.findFirst({
      where: {
        id: organizationId,
        verificationStatus: VerificationStatus.VERIFIED,
        kind: OrganizationKind.CHURCH,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        countryId: true,
        country: { select: { iso2: true, helpLines: true } },
      },
    });
  }
}

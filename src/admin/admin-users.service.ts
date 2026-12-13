import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import {
  BranchRoleType,
  CommentStatus,
  Prisma,
  UserStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import {
  AdminUsersQueryDto,
  SetSuperAdminDto,
  SetUserStatusDto,
} from './dto/admin.dto';

/**
 * Champs exposés d'un compte. Jamais de mot de passe (haché ou non) ni de code OTP :
 * seule l'existence d'un mot de passe est indiquée (`hasPassword`).
 */
const userListSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  isSuperAdmin: true,
  status: true,
  deletionScheduledAt: true,
  createdAt: true,
  ...userAvatarSelect,
  country: { select: { iso2: true, name: true, flag: true } },
  branchRoles: {
    select: {
      role: true,
      branch: {
        select: {
          organization: { select: { id: true, name: true, acronym: true } },
        },
      },
    },
  },
  _count: { select: { teachingsPreached: true } },
} satisfies Prisma.UserSelect;

type UserListRow = Prisma.UserGetPayload<{ select: typeof userListSelect }>;

/** Statut affiché : la suppression programmée est un état à part. */
function accountStatus(u: {
  status: UserStatus;
  deletionScheduledAt: Date | null;
}) {
  if (u.status === UserStatus.ACTIVE && u.deletionScheduledAt) {
    return 'DELETION_SCHEDULED' as const;
  }
  return u.status;
}

/** Profils d'un compte : fidèle, prédicateur, équipe d'église, Super Admin. */
function profiles(u: UserListRow) {
  const roles: string[] = [];
  if (u.isSuperAdmin) roles.push('SUPER_ADMIN');
  if (
    u.branchRoles.some((r) => r.role === BranchRoleType.PREACHER) ||
    u._count.teachingsPreached > 0
  ) {
    roles.push('PREACHER');
  }
  if (u.branchRoles.length > 0) roles.push('ORG_STAFF');
  if (!u.isSuperAdmin && u.branchRoles.length === 0) roles.push('BELIEVER');
  return roles;
}

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  private async present(u: UserListRow) {
    const { branchRoles, _count, ...rest } = await presentUserAvatar(
      this.storage,
      u,
    );
    const organizations = new Map<
      string,
      { id: string; name: string; acronym: string | null }
    >();
    for (const r of branchRoles) {
      organizations.set(r.branch.organization.id, r.branch.organization);
    }
    return {
      ...rest,
      accountStatus: accountStatus(u),
      roles: profiles(u),
      organizations: [...organizations.values()],
      teachingsCount: _count.teachingsPreached,
    };
  }

  async list(query: AdminUsersQueryDto) {
    const and: Prisma.UserWhereInput[] = [];
    for (const word of searchWords(query.search)) {
      const digits = word.replace(/[^\d]/g, '');
      and.push({
        OR: [
          { firstName: { contains: word, mode: 'insensitive' } },
          { lastName: { contains: word, mode: 'insensitive' } },
          { email: { contains: word, mode: 'insensitive' } },
          ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
        ],
      });
    }
    switch (query.role) {
      case 'BELIEVER':
        and.push({ isSuperAdmin: false, branchRoles: { none: {} } });
        break;
      case 'PREACHER':
        and.push({
          OR: [
            { branchRoles: { some: { role: BranchRoleType.PREACHER } } },
            { teachingsPreached: { some: {} } },
          ],
        });
        break;
      case 'ORG_STAFF':
        and.push({ branchRoles: { some: {} } });
        break;
      case 'SUPER_ADMIN':
        and.push({ isSuperAdmin: true });
        break;
    }
    switch (query.status) {
      case 'ACTIVE':
        and.push({ status: UserStatus.ACTIVE, deletionScheduledAt: null });
        break;
      case 'DELETION_SCHEDULED':
        and.push({
          status: UserStatus.ACTIVE,
          deletionScheduledAt: { not: null },
        });
        break;
      case 'SUSPENDED':
        and.push({ status: UserStatus.SUSPENDED });
        break;
      case 'DELETED':
        and.push({ status: UserStatus.DELETED });
        break;
      default:
        and.push({ status: { not: UserStatus.DELETED } });
    }
    if (query.country) {
      and.push({ country: { iso2: query.country.toUpperCase() } });
    }
    const where: Prisma.UserWhereInput = { AND: and };
    const order = query.order ?? (query.sort === 'name' ? 'asc' : 'desc');
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: userListSelect,
        orderBy:
          query.sort === 'name'
            ? [
                { lastName: { sort: order, nulls: 'last' } },
                { firstName: { sort: order, nulls: 'last' } },
                { id: 'asc' },
              ]
            : [{ createdAt: order }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: await Promise.all(rows.map((u) => this.present(u))),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async findOne(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        ...userListSelect,
        preacherTitle: true,
        bio: true,
        updatedAt: true,
        deletedAt: true,
        passwordHash: true,
        branchRoles: {
          select: {
            id: true,
            role: true,
            createdAt: true,
            branch: {
              select: {
                id: true,
                name: true,
                city: true,
                parentId: true,
                organization: {
                  select: {
                    id: true,
                    name: true,
                    acronym: true,
                    verificationStatus: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        _count: {
          select: {
            teachingsPreached: true,
            qualifiedListens: true,
            playbackProgress: true,
            likes: true,
            comments: { where: { status: { not: CommentStatus.DELETED } } },
            follows: true,
            followers: true,
            shares: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable.');
    const now = new Date();
    const [activeSessions, lastSession, lastPlayback, lastComment, lastLike] =
      await Promise.all([
        this.prisma.refreshToken.count({
          where: { userId: id, revokedAt: null, expiresAt: { gt: now } },
        }),
        this.prisma.refreshToken.findFirst({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
        this.prisma.playbackProgress.findFirst({
          where: { userId: id },
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        }),
        this.prisma.comment.findFirst({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
        this.prisma.like.findFirst({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
      ]);
    const lastActivityAt =
      [
        lastSession?.createdAt,
        lastPlayback?.updatedAt,
        lastComment?.createdAt,
        lastLike?.createdAt,
      ]
        .filter((d): d is Date => Boolean(d))
        .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

    // Dernière suspension (motif et auteur), lue dans le journal d'activité
    const suspension =
      user.status === UserStatus.SUSPENDED
        ? await this.prisma.auditLog.findFirst({
            where: { entityType: 'user', entityId: id, action: 'user.suspend' },
            orderBy: { createdAt: 'desc' },
            select: {
              createdAt: true,
              data: true,
              actor: { select: { id: true, firstName: true, lastName: true } },
            },
          })
        : null;

    const { passwordHash, branchRoles, _count, ...rest } = user;
    const presented = await this.present({
      ...rest,
      branchRoles,
      _count,
    });
    return {
      ...presented,
      preacherTitle: user.preacherTitle,
      bio: user.bio,
      updatedAt: user.updatedAt,
      deletedAt: user.deletedAt,
      hasPassword: Boolean(passwordHash),
      branchRoles: branchRoles.map((r) => ({
        id: r.id,
        role: r.role,
        createdAt: r.createdAt,
        branch: {
          id: r.branch.id,
          name: r.branch.name,
          city: r.branch.city,
          isMain: r.branch.parentId === null,
        },
        organization: r.branch.organization,
      })),
      counts: {
        teachings: _count.teachingsPreached,
        qualifiedListens: _count.qualifiedListens,
        listenedTeachings: _count.playbackProgress,
        likes: _count.likes,
        comments: _count.comments,
        follows: _count.follows,
        followers: _count.followers,
        shares: _count.shares,
        activeSessions,
      },
      lastActivityAt,
      suspension: suspension
        ? {
            at: suspension.createdAt,
            reason:
              (suspension.data as { reason?: string } | null)?.reason ?? null,
            by: suspension.actor,
          }
        : null,
    };
  }

  /** Nombre de Super Admins actifs (pour ne jamais retirer le dernier). */
  private activeSuperAdmins() {
    return this.prisma.user.count({
      where: { isSuperAdmin: true, status: UserStatus.ACTIVE },
    });
  }

  private async target(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        isSuperAdmin: true,
        email: true,
        passwordHash: true,
      },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable.');
    if (user.status === UserStatus.DELETED) {
      throw new ConflictException('Ce compte a été supprimé.');
    }
    return user;
  }

  /** Ferme toutes les sessions (jetons de renouvellement) ; renvoie le nombre de sessions fermées. */
  private async revokeSessions(userId: string) {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /**
   * Suspendre (connexion, renouvellement de session et toute requête refusés, sessions fermées)
   * ou réactiver un compte.
   */
  async setStatus(adminId: string, id: string, dto: SetUserStatusDto) {
    const user = await this.target(id);
    if (dto.status === 'SUSPENDED') {
      if (id === adminId) {
        throw new BadRequestException(
          'Vous ne pouvez pas suspendre votre propre compte.',
        );
      }
      if (
        user.isSuperAdmin &&
        user.status === UserStatus.ACTIVE &&
        (await this.activeSuperAdmins()) <= 1
      ) {
        throw new ConflictException(
          'Impossible de suspendre le dernier Super Admin actif.',
        );
      }
    }
    const status =
      dto.status === 'SUSPENDED' ? UserStatus.SUSPENDED : UserStatus.ACTIVE;
    if (user.status !== status) {
      await this.prisma.user.update({ where: { id }, data: { status } });
    }
    const closedSessions =
      status === UserStatus.SUSPENDED ? await this.revokeSessions(id) : 0;
    await this.audit.log({
      actorId: adminId,
      action:
        status === UserStatus.SUSPENDED ? 'user.suspend' : 'user.reactivate',
      entityType: 'user',
      entityId: id,
      data: { reason: dto.reason ?? null, closedSessions },
    });
    return this.findOne(id);
  }

  /** Déconnecter le compte de tous ses appareils. */
  async logoutAll(adminId: string, id: string) {
    await this.target(id);
    const closedSessions = await this.revokeSessions(id);
    await this.audit.log({
      actorId: adminId,
      action: 'user.logout_all',
      entityType: 'user',
      entityId: id,
      data: { closedSessions },
    });
    return { closedSessions };
  }

  /** Donner ou retirer l'accès Super Admin. */
  async setSuperAdmin(adminId: string, id: string, dto: SetSuperAdminDto) {
    const user = await this.target(id);
    if (dto.value) {
      if (user.status !== UserStatus.ACTIVE) {
        throw new ConflictException(
          'Réactivez d’abord ce compte avant de lui donner cet accès.',
        );
      }
      if (!user.email || !user.passwordHash) {
        throw new BadRequestException(
          "Ce compte n'a pas d'e-mail et de mot de passe : il ne pourrait pas se connecter à la console.",
        );
      }
    } else {
      if (id === adminId) {
        throw new BadRequestException(
          'Vous ne pouvez pas retirer votre propre accès Super Admin.',
        );
      }
      if (
        user.isSuperAdmin &&
        user.status === UserStatus.ACTIVE &&
        (await this.activeSuperAdmins()) <= 1
      ) {
        throw new ConflictException(
          'Impossible de retirer le dernier Super Admin actif.',
        );
      }
    }
    if (user.isSuperAdmin !== dto.value) {
      await this.prisma.user.update({
        where: { id },
        data: { isSuperAdmin: dto.value },
      });
      await this.audit.log({
        actorId: adminId,
        action: dto.value
          ? 'user.super_admin_grant'
          : 'user.super_admin_revoke',
        entityType: 'user',
        entityId: id,
      });
    }
    return this.findOne(id);
  }
}

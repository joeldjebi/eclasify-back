import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrganizationKind,
  VerificationStatus,
} from '../generated/prisma/client';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { PreachersService, publicPreacher } from './preachers.service';

/** Abonnements des fidèles connectés : prédicateurs et ministères. */
@Injectable()
export class FollowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly preachers: PreachersService,
  ) {}

  private async preacherState(userId: string, preacherId: string) {
    const [followerCount, mine] = await Promise.all([
      this.prisma.follow.count({ where: { preacherId } }),
      this.prisma.follow.count({ where: { preacherId, userId } }),
    ]);
    return { preacherId, followedByMe: mine > 0, followerCount };
  }

  private async organizationState(userId: string, organizationId: string) {
    const [followerCount, mine] = await Promise.all([
      this.prisma.follow.count({ where: { organizationId } }),
      this.prisma.follow.count({ where: { organizationId, userId } }),
    ]);
    return { organizationId, followedByMe: mine > 0, followerCount };
  }

  /** Suivre un prédicateur public (idempotent). */
  async followPreacher(userId: string, preacherId: string) {
    if (preacherId === userId) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous suivre vous-même.',
      );
    }
    const exists = await this.prisma.user.count({
      where: { AND: [{ id: preacherId }, publicPreacher()] },
    });
    if (!exists) throw new NotFoundException('Prédicateur introuvable.');
    await this.prisma.follow.createMany({
      data: [{ userId, preacherId }],
      skipDuplicates: true,
    });
    return this.preacherState(userId, preacherId);
  }

  async unfollowPreacher(userId: string, preacherId: string) {
    await this.prisma.follow.deleteMany({ where: { userId, preacherId } });
    return this.preacherState(userId, preacherId);
  }

  /** Suivre un ministère vérifié (idempotent). */
  async followOrganization(userId: string, organizationId: string) {
    const exists = await this.prisma.organization.count({
      where: {
        id: organizationId,
        verificationStatus: VerificationStatus.VERIFIED,
        // Une chaîne de serviteur ne se suit pas comme une église : on suit le serviteur
        kind: OrganizationKind.CHURCH,
      },
    });
    if (!exists) throw new NotFoundException('Ministère introuvable.');
    await this.prisma.follow.createMany({
      data: [{ userId, organizationId }],
      skipDuplicates: true,
    });
    return this.organizationState(userId, organizationId);
  }

  async unfollowOrganization(userId: string, organizationId: string) {
    await this.prisma.follow.deleteMany({ where: { userId, organizationId } });
    return this.organizationState(userId, organizationId);
  }

  /** Mes abonnements, du plus récent au plus ancien. */
  async list(userId: string) {
    const rows = await this.prisma.follow.findMany({
      where: {
        userId,
        OR: [{ preacherId: { not: null } }, { organizationId: { not: null } }],
      },
      select: {
        preacherId: true,
        createdAt: true,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
            verificationStatus: true,
            ...organizationDisplaySelect,
            _count: { select: { follows: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const preacherIds = rows.flatMap((r) =>
      r.preacherId ? [r.preacherId] : [],
    );
    const cards = await this.preachers.cardsByIds(preacherIds, userId);
    const preachers = rows.flatMap((r) => {
      const card = r.preacherId ? cards.get(r.preacherId) : undefined;
      return card ? [{ ...card, followedAt: r.createdAt }] : [];
    });
    const organizations = await Promise.all(
      rows
        .filter(
          (r) =>
            r.organization?.verificationStatus === VerificationStatus.VERIFIED,
        )
        .map(async (r) => {
          const { _count, verificationStatus, ...org } =
            await presentOrganizationLogo(this.storage, r.organization!);
          void verificationStatus;
          return {
            ...org,
            verified: true,
            followerCount: _count.follows,
            followedByMe: true,
            followedAt: r.createdAt,
          };
        }),
    );
    return { preachers, organizations };
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { seededPage, seededShuffle } from '../common/utils/seeded-order';
import {
  BranchRoleType,
  OrganizationKind,
  Prisma,
} from '../generated/prisma/client';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  CatalogService,
  firstVideoEpisode,
  publicTeachingSelect,
  visibleTeaching,
} from '../teachings/catalog.service';
import { coverImageSelect, resolveCover } from '../teachings/cover';
import { preacherSelect, presentPreacher } from '../users/preacher';
import { PreachersQueryDto, UpdatePreacherProfileDto } from './dto/social.dto';

/** Enseignements récents renvoyés sur la page d'un prédicateur (la suite : /catalog/teachings?preacherId=). */
const PROFILE_TEACHINGS = 20;

/**
 * Les pages Pasteur ne comptent que les enseignements d'églises : le contenu d'un serviteur de Dieu
 * (chaîne SERVANT_CHANNEL) a sa propre page, sous /servants.
 */
const inChurch: Prisma.TeachingWhereInput = {
  branch: { organization: { kind: OrganizationKind.CHURCH } },
};

/**
 * Un prédicateur est public dès qu'il a au moins un enseignement visible
 * (les onglets vides ne s'affichent pas, comme sur une chaîne YouTube).
 */
export const publicPreacher = (
  extra: Prisma.TeachingWhereInput = {},
): Prisma.UserWhereInput => ({
  // Compte supprimé : plus de page Pasteur (ses enseignements restent au ministère)
  deletedAt: null,
  teachingsPreached: { some: { AND: [visibleTeaching(), inChurch, extra] } },
});

const preacherCardSelect = {
  ...preacherSelect,
  bio: true,
  _count: {
    select: {
      followers: true,
      teachingsPreached: { where: { AND: [visibleTeaching(), inChurch] } },
    },
  },
} satisfies Prisma.UserSelect;

type PreacherCardRow = Prisma.UserGetPayload<{
  select: typeof preacherCardSelect;
}>;

/** Pages Pasteur : le prédicateur comme visage, l'église comme garant. */
@Injectable()
export class PreachersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly catalog: CatalogService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /** Églises (ministères vérifiés) où chaque prédicateur a des enseignements visibles. */
  private async churchesOf(preacherIds: string[]) {
    const rows = await this.prisma.teaching.findMany({
      where: {
        AND: [visibleTeaching(), inChurch, { preacherId: { in: preacherIds } }],
      },
      distinct: ['preacherId', 'branchId'],
      select: {
        preacherId: true,
        branch: {
          select: {
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
                ...organizationDisplaySelect,
              },
            },
          },
        },
      },
    });
    type OrgRow = (typeof rows)[number]['branch']['organization'];
    const byPreacher = new Map<string, Map<string, OrgRow>>();
    for (const row of rows) {
      const orgs = byPreacher.get(row.preacherId) ?? new Map<string, OrgRow>();
      orgs.set(row.branch.organization.id, row.branch.organization);
      byPreacher.set(row.preacherId, orgs);
    }
    const entries = await Promise.all(
      [...byPreacher].map(async ([preacherId, orgs]) => {
        const churches = await Promise.all(
          [...orgs.values()].map(async (o) => ({
            ...(await presentOrganizationLogo(this.storage, o)),
            // Seuls les ministères vérifiés publient : toujours vrai ici
            verified: true,
          })),
        );
        return [preacherId, churches] as const;
      }),
    );
    return new Map(entries);
  }

  /** Prédicateurs suivis par le fidèle connecté parmi [ids]. */
  private async followedSet(viewerId: string | undefined, ids: string[]) {
    if (!viewerId || ids.length === 0) return new Set<string | null>();
    const rows = await this.prisma.follow.findMany({
      where: { userId: viewerId, preacherId: { in: ids } },
      select: { preacherId: true },
    });
    return new Set(rows.map((r) => r.preacherId));
  }

  private async presentCards(rows: PreacherCardRow[], viewerId?: string) {
    const ids = rows.map((r) => r.id);
    const [churches, followed] = await Promise.all([
      this.churchesOf(ids),
      this.followedSet(viewerId, ids),
    ]);
    return Promise.all(
      rows.map(async ({ _count, bio, ...p }) => ({
        ...(await presentPreacher(this.storage, p)),
        bio,
        churches: churches.get(p.id) ?? [],
        followerCount: _count.followers,
        followedByMe: followed.has(p.id),
        teachingCount: _count.teachingsPreached,
      })),
    );
  }

  /** Cartes de prédicateurs publics parmi [ids] (ordre non garanti). */
  async cardsByIds(ids: string[], viewerId?: string) {
    if (ids.length === 0) return new Map<string, PreacherCard>();
    const rows = await this.prisma.user.findMany({
      where: { AND: [{ id: { in: ids } }, publicPreacher()] },
      select: preacherCardSelect,
    });
    const cards = await this.presentCards(rows, viewerId);
    return new Map(cards.map((c) => [c.id, c]));
  }

  async list(query: PreachersQueryDto, viewerId?: string) {
    const words = (query.search ?? '').trim().split(/\s+/).filter(Boolean);
    const where: Prisma.UserWhereInput = {
      AND: [
        publicPreacher(
          query.organizationId
            ? { branch: { organizationId: query.organizationId } }
            : {},
        ),
        // Chaque mot doit figurer dans le prénom ou le nom
        ...words.map((w) => ({
          OR: [
            { firstName: { contains: w, mode: 'insensitive' as const } },
            { lastName: { contains: w, mode: 'insensitive' as const } },
          ],
        })),
      ],
    };
    let rows: PreacherCardRow[];
    let total: number;
    if (query.seed) {
      const ids = await this.prisma.user.findMany({
        where,
        select: { id: true },
      });
      total = ids.length;
      rows = await seededPage(ids, query.seed, paginate(query), (page) =>
        this.prisma.user.findMany({
          where: { id: { in: page } },
          select: preacherCardSelect,
        }),
      );
    } else {
      [rows, total] = await this.prisma.$transaction([
        this.prisma.user.findMany({
          where,
          select: preacherCardSelect,
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
          ...paginate(query),
        }),
        this.prisma.user.count({ where }),
      ]);
    }
    return {
      items: await this.presentCards(rows, viewerId),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Page Pasteur : profil, enseignements récents et séries. */
  async findOne(id: string, viewerId?: string, seed?: string) {
    const row = await this.prisma.user.findFirst({
      where: { AND: [{ id }, publicPreacher()] },
      select: preacherCardSelect,
    });
    if (!row) throw new NotFoundException('Prédicateur introuvable.');
    const [card] = await this.presentCards([row], viewerId);

    const teachingRows = await this.prisma.teaching.findMany({
      where: { AND: [visibleTeaching(), inChurch, { preacherId: id }] },
      select: publicTeachingSelect,
      orderBy: { publishedAt: 'desc' },
      take: PROFILE_TEACHINGS,
    });
    const seriesRows = await this.prisma.series.findMany({
      where: {
        isDraft: false,
        teachings: {
          some: { AND: [visibleTeaching(), inChurch, { preacherId: id }] },
        },
      },
      select: {
        id: true,
        title: true,
        type: true,
        language: true,
        cover: { select: coverImageSelect },
        teachings: firstVideoEpisode(),
        branch: {
          select: {
            organization: {
              select: { id: true, name: true, ...organizationDisplaySelect },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const series = await Promise.all(
      seriesRows.map(async ({ cover, teachings, branch, ...s }) => {
        const organization = await presentOrganizationLogo(
          this.storage,
          branch.organization,
        );
        return {
          ...s,
          organization,
          ...(await resolveCover(this.storage, {
            series: cover,
            video: teachings[0]?.media,
            logoUrl: organization.logoUrl,
          })),
        };
      }),
    );
    return {
      ...card,
      teachings: await this.catalog.presentMany(teachingRows, viewerId),
      series: seed ? seededShuffle(series, seed) : series,
    };
  }

  // ── Back-office : présentation des prédicateurs d'une église ──

  /** Membres de l'équipe de l'organisation, avec leur présentation publique (ORG_ADMIN). */
  async listForOrganization(userId: string, organizationId: string) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const rows = await this.prisma.user.findMany({
      where: { branchRoles: { some: { branch: { organizationId } } } },
      select: {
        ...preacherSelect,
        bio: true,
        branchRoles: {
          where: { branch: { organizationId } },
          select: { role: true, branch: { select: { id: true, name: true } } },
        },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    return Promise.all(
      rows.map(async ({ bio, branchRoles, ...p }) => ({
        ...(await presentPreacher(this.storage, p)),
        bio,
        roles: branchRoles,
      })),
    );
  }

  /** Modifier le titre et la bio d'un membre de l'équipe (ORG_ADMIN). */
  async updateForOrganization(
    userId: string,
    organizationId: string,
    preacherId: string,
    dto: UpdatePreacherProfileDto,
  ) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const member = await this.prisma.branchRole.findFirst({
      where: { userId: preacherId, branch: { organizationId } },
    });
    if (!member) {
      throw new NotFoundException(
        "Ce prédicateur n'appartient pas à l'équipe de l'organisation.",
      );
    }
    const updated = await this.prisma.user.update({
      where: { id: preacherId },
      data: { preacherTitle: dto.preacherTitle, bio: dto.bio },
      select: { ...preacherSelect, bio: true },
    });
    await this.audit.log({
      actorId: userId,
      action: 'preacher.profile.update',
      entityType: 'user',
      entityId: preacherId,
      data: { organizationId, fields: Object.keys(dto) },
    });
    const { bio, ...p } = updated;
    return { ...(await presentPreacher(this.storage, p)), bio };
  }
}

export type PreacherCard = Awaited<
  ReturnType<PreachersService['presentCards']>
>[number];

import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import { seededPage, seededShuffle } from '../common/utils/seeded-order';
import {
  MediaStatus,
  Prisma,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  PublicOrganizationsQueryDto,
  PublicTeachingsQueryDto,
} from './dto/teachings-query.dto';

/** Un enseignement est visible s'il est publié, daté du passé, dans une branche active d'un ministère vérifié, avec un audio prêt. */
const visibleTeaching = (): Prisma.TeachingWhereInput => ({
  status: TeachingStatus.PUBLISHED,
  publishedAt: { lte: new Date() },
  media: { status: MediaStatus.READY },
  branch: {
    isActive: true,
    organization: { verificationStatus: VerificationStatus.VERIFIED },
  },
});

const publicOrganizationSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  ...organizationDisplaySelect,
  country: { select: { iso2: true, name: true } },
} satisfies Prisma.OrganizationSelect;

const visibleOrganization: Prisma.OrganizationWhereInput = {
  verificationStatus: VerificationStatus.VERIFIED,
};

const publicTeachingSelect = {
  id: true,
  title: true,
  description: true,
  bibleReferences: true,
  episodeNumber: true,
  publishedAt: true,
  preacher: { select: { id: true, firstName: true, lastName: true } },
  series: { select: { id: true, title: true, type: true } },
  branch: {
    select: {
      id: true,
      name: true,
      city: true,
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
  media: {
    select: {
      kind: true,
      durationSec: true,
      streamPath: true,
      videoPath: true,
    },
  },
  cover: { select: { originalPath: true } },
} satisfies Prisma.TeachingSelect;

type PublicTeachingRow = Prisma.TeachingGetPayload<{
  select: typeof publicTeachingSelect;
}>;

/** Catalogue public, lu par l'app mobile (aucune connexion requise). */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Remplace les chemins de stockage par des liens de lecture temporaires. */
  private async present(row: PublicTeachingRow, withStream: boolean) {
    const { media, cover, ...rest } = row;
    return {
      ...rest,
      branch: {
        ...rest.branch,
        organization: await presentOrganizationLogo(
          this.storage,
          rest.branch.organization,
        ),
      },
      mediaKind: media?.kind ?? 'AUDIO',
      durationSec: media?.durationSec ?? null,
      coverUrl: cover ? await this.storage.signedUrl(cover.originalPath) : null,
      ...(withStream && media?.streamPath
        ? { streamUrl: await this.storage.signedUrl(media.streamPath) }
        : {}),
      ...(withStream && media?.videoPath
        ? { videoUrl: await this.storage.signedUrl(media.videoPath) }
        : {}),
    };
  }

  async listOrganizations(query: PublicOrganizationsQueryDto) {
    const where: Prisma.OrganizationWhereInput = {
      ...visibleOrganization,
      country: query.country
        ? { iso2: query.country.toUpperCase() }
        : undefined,
      name: query.search
        ? { contains: query.search, mode: 'insensitive' }
        : undefined,
    };
    let rows: Prisma.OrganizationGetPayload<{
      select: typeof publicOrganizationSelect;
    }>[];
    let total: number;
    if (query.seed) {
      // Ordre aléatoire stable (graine de l'app)
      const ids = await this.prisma.organization.findMany({
        where,
        select: { id: true },
      });
      total = ids.length;
      rows = await seededPage(ids, query.seed, paginate(query), (page) =>
        this.prisma.organization.findMany({
          where: { id: { in: page } },
          select: publicOrganizationSelect,
        }),
      );
    } else {
      [rows, total] = await this.prisma.$transaction([
        this.prisma.organization.findMany({
          where,
          select: publicOrganizationSelect,
          orderBy: { name: 'asc' },
          ...paginate(query),
        }),
        this.prisma.organization.count({ where }),
      ]);
    }
    return {
      items: await Promise.all(
        rows.map((o) => presentOrganizationLogo(this.storage, o)),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async findOrganization(slug: string, seed?: string) {
    const org = await this.prisma.organization.findFirst({
      where: { ...visibleOrganization, slug },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        ...organizationDisplaySelect,
        country: { select: { iso2: true, name: true, currencyCode: true } },
        branches: {
          where: { isActive: true },
          select: { id: true, name: true, city: true, parentId: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!org) throw new NotFoundException('Ministère introuvable.');
    const series = await this.prisma.series.findMany({
      where: {
        branch: { organizationId: org.id, isActive: true },
        teachings: { some: visibleTeaching() },
      },
      select: { id: true, title: true, type: true, branchId: true },
      orderBy: { createdAt: 'desc' },
    });
    return {
      ...(await presentOrganizationLogo(this.storage, org)),
      series: seed ? seededShuffle(series, seed) : series,
    };
  }

  async listTeachings(query: PublicTeachingsQueryDto) {
    const where: Prisma.TeachingWhereInput = {
      AND: [
        visibleTeaching(),
        {
          branchId: query.branchId,
          preacherId: query.preacherId,
          seriesId: query.seriesId,
          branch: query.organizationId
            ? { organizationId: query.organizationId }
            : undefined,
          title: query.search
            ? { contains: query.search, mode: 'insensitive' }
            : undefined,
        },
      ],
    };
    let rows: PublicTeachingRow[];
    let total: number;
    if (query.seed && !query.seriesId) {
      // Ordre aléatoire stable ; dans une série, les épisodes restent dans l'ordre de publication
      const ids = await this.prisma.teaching.findMany({
        where,
        select: { id: true },
      });
      total = ids.length;
      rows = await seededPage(ids, query.seed, paginate(query), (page) =>
        this.prisma.teaching.findMany({
          where: { id: { in: page } },
          select: publicTeachingSelect,
        }),
      );
    } else {
      [rows, total] = await this.prisma.$transaction([
        this.prisma.teaching.findMany({
          where,
          select: publicTeachingSelect,
          orderBy: { publishedAt: 'desc' },
          ...paginate(query),
        }),
        this.prisma.teaching.count({ where }),
      ]);
    }
    const items = await Promise.all(rows.map((r) => this.present(r, false)));
    return { items, total, page: query.page, limit: query.limit };
  }

  /** Détail d'un enseignement, avec le lien d'écoute. */
  async findTeaching(id: string) {
    const row = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id }] },
      select: publicTeachingSelect,
    });
    if (!row) throw new NotFoundException('Enseignement introuvable.');
    return this.present(row, true);
  }

  async findSeries(id: string) {
    const series = await this.prisma.series.findFirst({
      where: {
        id,
        branch: {
          isActive: true,
          organization: visibleOrganization,
        },
      },
      select: {
        id: true,
        title: true,
        description: true,
        type: true,
        cover: { select: { originalPath: true } },
        branch: {
          select: {
            id: true,
            name: true,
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
    if (!series) throw new NotFoundException('Série introuvable.');
    const rows = await this.prisma.teaching.findMany({
      where: { AND: [visibleTeaching(), { seriesId: id }] },
      select: publicTeachingSelect,
      orderBy: [{ episodeNumber: 'asc' }, { publishedAt: 'asc' }],
    });
    const { cover, ...rest } = series;
    return {
      ...rest,
      branch: {
        ...rest.branch,
        organization: await presentOrganizationLogo(
          this.storage,
          rest.branch.organization,
        ),
      },
      coverUrl: cover ? await this.storage.signedUrl(cover.originalPath) : null,
      teachings: await Promise.all(rows.map((r) => this.present(r, false))),
    };
  }

  /** Enregistre une écoute (statistiques), avec ou sans compte. */
  async recordListen(
    teachingId: string,
    userId: string | undefined,
    secondsListened = 0,
  ) {
    const exists = await this.prisma.teaching.count({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
    });
    if (!exists) throw new NotFoundException('Enseignement introuvable.');
    await this.prisma.listen.create({
      data: { teachingId, userId, secondsListened },
    });
  }
}

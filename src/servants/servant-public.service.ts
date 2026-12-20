import { Injectable, NotFoundException } from '@nestjs/common';
import {
  PaginationQueryDto,
  paginate,
} from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import { AppLanguage } from '../common/i18n/language';
import { Prisma, VerificationStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { profilePhotoSelect, profilePhotoUrl } from '../users/user-avatar';
import {
  firstVideoEpisode,
  visibleTeaching,
} from '../teachings/catalog.service';
import { coverImageSelect, resolveCover } from '../teachings/cover';
import { ServantDirectoryQueryDto } from './dto/servant.dto';
import { ServantLinks } from './servant-rules';
import { presentType, servantTypeSelect } from './servant-types.service';

const cardSelect = {
  id: true,
  slug: true,
  displayName: true,
  ...profilePhotoSelect,
  city: true,
  verifiedAt: true,
  type: { select: servantTypeSelect },
  country: { select: { iso2: true, name: true, nameEn: true } },
  _count: { select: { follows: true } },
} satisfies Prisma.ServantProfileSelect;

type CardRow = Prisma.ServantProfileGetPayload<{ select: typeof cardSelect }>;

/** Annuaire et page publique des serviteurs validés. */
@Injectable()
export class ServantPublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async directory(q: ServantDirectoryQueryDto, lang: AppLanguage) {
    const where: Prisma.ServantProfileWhereInput = {
      status: VerificationStatus.VERIFIED,
      type: q.type ? { slug: q.type } : undefined,
      country: q.country ? { iso2: q.country.toUpperCase() } : undefined,
      AND: searchWords(q.q).map((w) => ({
        OR: [
          { displayName: { contains: w, mode: 'insensitive' as const } },
          { city: { contains: w, mode: 'insensitive' as const } },
        ],
      })),
    };
    const [rows, total] = await Promise.all([
      this.prisma.servantProfile.findMany({
        where,
        select: cardSelect,
        // Les plus suivis d'abord, puis par nom
        orderBy: [
          { follows: { _count: 'desc' } },
          { displayName: 'asc' },
          { id: 'asc' },
        ],
        ...paginate(q),
      }),
      this.prisma.servantProfile.count({ where }),
    ]);
    return {
      items: await Promise.all(rows.map((r) => this.card(r, lang))),
      total,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Serviteurs validés que suit le fidèle, du plus récemment suivi au plus ancien. */
  async following(userId: string, q: PaginationQueryDto, lang: AppLanguage) {
    const where: Prisma.ServantFollowWhereInput = {
      userId,
      servant: { status: VerificationStatus.VERIFIED },
    };
    const [rows, total] = await Promise.all([
      this.prisma.servantFollow.findMany({
        where,
        select: { createdAt: true, servant: { select: cardSelect } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(q),
      }),
      this.prisma.servantFollow.count({ where }),
    ]);
    return {
      items: await Promise.all(
        rows.map(async (r) => ({
          ...(await this.card(r.servant, lang)),
          followedAt: r.createdAt,
        })),
      ),
      total,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Page d'un serviteur validé (par son adresse ou son identifiant). */
  async page(slugOrId: string, lang: AppLanguage, viewerId?: string) {
    const isUuid = /^[0-9a-f-]{36}$/i.test(slugOrId);
    const p = await this.prisma.servantProfile.findFirst({
      where: {
        status: VerificationStatus.VERIFIED,
        ...(isUuid ? { id: slugOrId } : { slug: slugOrId }),
      },
      select: {
        ...cardSelect,
        bio: true,
        links: true,
        userId: true,
        channelOrganizationId: true,
      },
    });
    if (!p) throw new NotFoundException('Serviteur introuvable.');
    const following = viewerId
      ? (await this.prisma.servantFollow.count({
          where: { userId: viewerId, servantId: p.id },
        })) > 0
      : false;
    const card = await this.card(p, lang);
    const { series, podcasts, teachings } = await this.content(
      p.channelOrganizationId,
      card.photoUrl,
    );
    return {
      ...card,
      bio: p.bio,
      links: (p.links as ServantLinks | null) ?? {},
      following,
      isMine: viewerId === p.userId,
      /** Séries (au moins un enseignement visible), les plus récentes d'abord */
      series,
      /** Podcasts (au moins un enseignement visible) */
      podcasts,
      stats: { followers: card.followers, teachings },
    };
  }

  /** Séries, podcasts et nombre d'enseignements visibles de la chaîne (rien sans chaîne). */
  private async content(
    organizationId: string | null,
    photoUrl: string | null,
  ) {
    if (!organizationId) return { series: [], podcasts: [], teachings: 0 };
    const [rows, teachings] = await Promise.all([
      this.prisma.series.findMany({
        where: {
          isDraft: false,
          branch: { organizationId, isActive: true },
          teachings: { some: visibleTeaching() },
        },
        select: {
          id: true,
          title: true,
          description: true,
          type: true,
          language: true,
          cover: { select: coverImageSelect },
          teachings: firstVideoEpisode(),
          _count: { select: { teachings: { where: visibleTeaching() } } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.teaching.count({
        where: {
          AND: [visibleTeaching(), { branch: { organizationId } }],
        },
      }),
    ]);
    const items = await Promise.all(
      rows.map(async ({ cover, teachings: first, _count, ...s }) => ({
        ...s,
        episodeCount: _count.teachings,
        ...(await resolveCover(this.storage, {
          series: cover,
          video: first[0]?.media,
          logoUrl: photoUrl,
        })),
      })),
    );
    return {
      series: items.filter((s) => s.type === 'SERIES'),
      podcasts: items.filter((s) => s.type === 'PODCAST'),
      teachings,
    };
  }

  private async card(r: CardRow, lang: AppLanguage) {
    return {
      id: r.id,
      slug: r.slug,
      displayName: r.displayName,
      photoUrl: await profilePhotoUrl(this.storage, r),
      city: r.city,
      country: {
        iso2: r.country.iso2,
        name:
          lang === 'en' ? (r.country.nameEn ?? r.country.name) : r.country.name,
      },
      type: presentType(r.type, lang),
      verified: true,
      verifiedAt: r.verifiedAt,
      followers: r._count.follows,
    };
  }
}

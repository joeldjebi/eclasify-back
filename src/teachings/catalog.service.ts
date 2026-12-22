import {
  HlsPlaylistService,
  hlsPlaybackSelect,
} from '../media/hls/hls-playlist.service';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  asServantOrganization,
  asServantPreacher,
  organizationServantSelect,
  presentServant,
} from '../servants/servant-channel-presenter';
import { countedComments } from '../comments/comment-rules';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  localizedThemeSelect,
  localizeName,
} from '../common/i18n/reference-data';
import { currentLanguage } from '../common/i18n/request-language';
import { seededPage, seededShuffle } from '../common/utils/seeded-order';
import {
  ListenerIdentity,
  QualifiedListensService,
  QualifyResult,
} from '../engagement/qualified-listens.service';
import {
  DownloadResult,
  TeachingCountersService,
} from '../engagement/teaching-counters.service';
import {
  DubStatus,
  MediaKind,
  MediaStatus,
  OrganizationKind,
  Prisma,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { liveOrganizationIds } from '../lives/live-presenter';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentSubtitles } from '../subtitles/subtitle-rules';
import { youtubeWatchUrl } from './youtube';
import { preacherSelect, presentPreacher } from '../users/preacher';
import {
  coverImageSelect,
  hasVideoThumbnail,
  posterImageSelect,
  resolveCover,
  resolvePoster,
  videoThumbnailSelect,
} from './cover';
import {
  PublicOrganizationsQueryDto,
  PublicSeriesQueryDto,
  PublicTeachingsQueryDto,
} from './dto/teachings-query.dto';

/**
 * Thèmes actifs d'un enseignement, dans l'ordre défini par le Super Admin
 * (avec le nom anglais : voir localizeName).
 */
export const teachingThemesSelect = {
  where: { theme: { isActive: true } },
  orderBy: { theme: { sortOrder: 'asc' } },
  select: {
    theme: { select: localizedThemeSelect },
  },
} satisfies Prisma.Teaching$themesArgs;

/** Filtre « langue du contenu » (fr, en) ; sans valeur, toutes les langues. */
export const withLanguage = (language?: string): Prisma.TeachingWhereInput =>
  language ? { language } : {};

/** Filtre « thème » (slug d'un thème actif). */
export const withTheme = (slug?: string): Prisma.TeachingWhereInput =>
  slug ? { themes: { some: { theme: { slug, isActive: true } } } } : {};

/**
 * Un enseignement est visible s'il est publié, daté du passé, dans une branche active d'un ministère vérifié,
 * avec un audio prêt, et s'il n'a pas été masqué par le Super Admin (modération plateforme).
 */
/**
 * Série visible dans l'app : pas en préparation (envoi groupé), dans une branche active d'une
 * organisation vérifiée (église ou chaîne de serviteur validé).
 */
export const visibleSeries = (): Prisma.SeriesWhereInput => ({
  isDraft: false,
  branch: {
    isActive: true,
    organization: { verificationStatus: VerificationStatus.VERIFIED },
  },
});

export const visibleTeaching = (): Prisma.TeachingWhereInput => ({
  status: TeachingStatus.PUBLISHED,
  hiddenByAdmin: false,
  // Premier film d'un ministère pas encore validé par le Super Admin
  awaitingFilmReview: false,
  publishedAt: { lte: new Date() },
  // Fichier traité, ou vidéo YouTube lue avec le lecteur intégré
  OR: [
    { media: { status: MediaStatus.READY } },
    { youtubeVideoId: { not: null } },
  ],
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
  country: { select: { iso2: true, name: true, nameEn: true } },
  _count: { select: { follows: true } },
} satisfies Prisma.OrganizationSelect;

/**
 * Église visible (annuaire, page ministère, suivi, prière, boutique…) : vérifiée ET de nature église.
 * Une chaîne de serviteur n'est jamais une église, même validée : ses contenus passent par
 * `visibleTeaching` / `visibleSeries`, qui ne regardent pas la nature.
 */
export const visibleChurch: Prisma.OrganizationWhereInput = {
  verificationStatus: VerificationStatus.VERIFIED,
  kind: OrganizationKind.CHURCH,
};

export const publicTeachingSelect = {
  id: true,
  title: true,
  description: true,
  /** Langue dans laquelle le message a été prêché (fr, en) : jamais traduit */
  language: true,
  bibleReferences: true,
  episodeNumber: true,
  publishedAt: true,
  commentsEnabled: true,
  youtubeVideoId: true,
  externalDurationSec: true,
  genre: true,
  ageRating: true,
  access: true,
  poster: { select: posterImageSelect },
  preacher: { select: preacherSelect },
  themes: teachingThemesSelect,
  _count: { select: { likes: true, comments: { where: countedComments } } },
  series: {
    select: {
      id: true,
      title: true,
      type: true,
      language: true,
      cover: { select: coverImageSelect },
      poster: { select: posterImageSelect },
    },
  },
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
          ...organizationServantSelect,
        },
      },
    },
  },
  media: {
    select: {
      durationSec: true,
      streamPath: true,
      videoPath: true,
      ...hlsPlaybackSelect,
      ...videoThumbnailSelect,
      dubTracks: {
        where: { status: DubStatus.READY, published: true },
        orderBy: { language: 'asc' },
        select: {
          language: true,
          source: true,
          downloadPath: true,
          downloadSizeBytes: true,
        },
      },
      subtitleTracks: {
        where: { published: true },
        orderBy: { language: 'asc' },
        select: { language: true, source: true, translated: true },
      },
    },
  },
  cover: { select: coverImageSelect },
} satisfies Prisma.TeachingSelect;

export interface DownloadFile {
  /** Langue du fichier renvoyé (celle demandée si un doublage publié existe, sinon l'original) */
  language: string | null;
  downloadUrl: string | null;
  downloadSize: number | null;
}

export type PublicTeachingRow = Prisma.TeachingGetPayload<{
  select: typeof publicTeachingSelect;
}>;

/** Premier épisode visible d'une série ayant une image extraite de sa vidéo. */
export const firstVideoEpisode = () =>
  ({
    where: {
      AND: [
        visibleTeaching(),
        {
          media: {
            kind: MediaKind.VIDEO,
            OR: [
              { thumbnailPath: { not: null } },
              { thumbnailSquarePath: { not: null } },
            ],
          },
        },
      ],
    },
    orderBy: [
      { episodeNumber: { sort: 'asc', nulls: 'last' } },
      { publishedAt: 'asc' },
    ],
    take: 1,
    select: { media: { select: videoThumbnailSelect } },
  }) satisfies Prisma.Series$teachingsArgs;

/** Catalogue public, lu par l'app mobile (aucune connexion requise). */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly qualifiedListens: QualifiedListensService,
    private readonly counters: TeachingCountersService,
    private readonly hls: HlsPlaylistService,
  ) {}

  /**
   * Remplace les chemins de stockage par des liens de lecture temporaires et choisit
   * la pochette (enseignement → série → image de la vidéo → logo → aucune).
   * `likedByMe` : le fidèle connecté a aimé l'enseignement (false sans connexion).
   * `listenCount` : écoutes qualifiées depuis toujours (voir QualifiedListensService.countByTeaching).
   * `shareCount`, `downloadCount` : voir TeachingCountersService.
   */
  private async present(
    row: PublicTeachingRow,
    withStream: boolean,
    likedByMe: boolean,
    counts: {
      listenCount: number;
      shareCount: number;
      downloadCount: number;
      helpedCount: number;
    },
  ) {
    const {
      media,
      cover,
      series,
      themes,
      _count,
      preacher,
      youtubeVideoId,
      externalDurationSec,
      poster,
      ...rest
    } = row;
    const lang = currentLanguage();
    // Contenu d'une chaîne de serviteur : `servant`, et nom + photo du serviteur à la place de
    // l'« église » pour les versions de l'app qui ne connaissent pas encore ce champ
    const { servantChannel, ...orgFields } = rest.branch.organization;
    const servant = await presentServant(
      this.storage,
      { kind: orgFields.kind, servantChannel },
      lang,
    );
    const organization = asServantOrganization(
      await presentOrganizationLogo(this.storage, orgFields),
      servant,
    );
    const seriesInfo = series
      ? {
          id: series.id,
          title: series.title,
          type: series.type,
          language: series.language,
        }
      : null;
    const playback = withStream ? await this.hls.present(media) : null;
    return {
      ...rest,
      preacher: asServantPreacher(
        await presentPreacher(this.storage, preacher),
        servant,
      ),
      /** Serviteur de Dieu qui publie (null pour une église) */
      servant,
      // Noms des thèmes dans la langue de la requête (français si la traduction manque)
      themes: themes.map((t) => localizeName(t.theme, lang)),
      likeCount: _count.likes,
      likedByMe,
      /** Écoutes qualifiées depuis toujours, hors équipe de l'église (« 1,2 k écoutes ») */
      listenCount: counts.listenCount,
      /** Liens de partage créés, hors équipe de l'église */
      shareCount: counts.shareCount,
      /** Personnes ayant téléchargé hors ligne (une fois chacune), hors équipe de l'église */
      downloadCount: counts.downloadCount,
      /** « Ce message m'a aidé » : fidèles ayant réagi, hors équipe de l'église */
      helpedCount: counts.helpedCount,
      /** Commentaires visibles (principaux et réponses) ; 0 si les commentaires sont désactivés */
      commentCount: rest.commentsEnabled ? _count.comments : 0,
      series: seriesInfo,
      branch: { ...rest.branch, organization },
      /**
       * Genre (MESSAGE, FILM, DOCUMENTARY, DRAMA), mention d'âge (ALL, AGE_12, AGE_16 ; null
       * pour un message), accès (FREE) et affiche verticale 2:3 (celle du drama à défaut)
       */
      posterUrl: await resolvePoster(this.storage, {
        teaching: poster,
        series: series?.poster,
      }),
      mediaKind: youtubeVideoId ? 'VIDEO' : (media?.kind ?? 'AUDIO'),
      durationSec: media?.durationSec ?? externalDurationSec ?? null,
      /**
       * Vidéo YouTube (null sinon) : à lire avec le lecteur YouTube intégré ; pas de lien de
       * lecture Eclesify, de hors ligne, de doublage ni de sous-titres pour ce message
       */
      youtube: youtubeVideoId
        ? { videoId: youtubeVideoId, url: youtubeWatchUrl(youtubeVideoId) }
        : null,
      ...(await resolveCover(this.storage, {
        teaching: cover,
        series: series?.cover,
        video: media,
        youtubeVideoId,
        logoUrl: organization.logoUrl,
      })),
      ...(withStream && media?.streamPath
        ? { streamUrl: await this.storage.signedUrl(media.streamPath) }
        : {}),
      ...(withStream && media?.videoPath
        ? { videoUrl: await this.storage.signedUrl(media.videoPath) }
        : {}),
      // HLS adaptatif et fichier léger hors-ligne (null tant que le HLS n'est pas prêt) ;
      // les champs ci-dessus restent le repli pour les clients qui ne lisent pas encore le HLS
      ...(withStream ? playback : {}),
      // Versions audio : l'original (mêmes URL que ci-dessus) puis les doublages publiés
      ...(withStream && playback
        ? {
            audioTracks: await this.hls.audioTracks(
              media,
              playback,
              rest.language,
              Boolean(
                media?.streamPath || media?.videoPath || media?.hlsMasterPath,
              ),
              media?.dubTracks ?? [],
            ),
          }
        : {}),
      // Sous-titres publiés (fr, en) : [] s'il n'y en a pas
      ...(withStream
        ? { subtitles: presentSubtitles(rest.id, media?.subtitleTracks) }
        : {}),
    };
  }

  /** Enseignements parmi [ids] aimés par le fidèle connecté. */
  private async likedSet(viewerId: string | undefined, ids: string[]) {
    if (!viewerId || ids.length === 0) return new Set<string>();
    const rows = await this.prisma.like.findMany({
      where: { userId: viewerId, teachingId: { in: ids } },
      select: { teachingId: true },
    });
    return new Set(rows.map((r) => r.teachingId));
  }

  /** Présente une liste d'enseignements pour un fidèle (connecté ou non), dans le même ordre. */
  async presentMany(
    rows: PublicTeachingRow[],
    viewerId?: string,
    withStream = false,
  ) {
    const ids = rows.map((r) => r.id);
    const [liked, listens, shares, downloads, helped] = await Promise.all([
      this.likedSet(viewerId, ids),
      this.qualifiedListens.countByTeaching(ids),
      this.counters.shareCountByTeaching(ids),
      this.counters.downloadCountByTeaching(ids),
      this.counters.helpedCountByTeaching(ids),
    ]);
    return Promise.all(
      rows.map((r) =>
        this.present(r, withStream, liked.has(r.id), {
          listenCount: listens.get(r.id) ?? 0,
          shareCount: shares.get(r.id) ?? 0,
          downloadCount: downloads.get(r.id) ?? 0,
          helpedCount: helped.get(r.id) ?? 0,
        }),
      ),
    );
  }

  /** Abonnements du fidèle connecté parmi ces organisations. */
  private async followedOrganizations(
    viewerId: string | undefined,
    ids: string[],
  ) {
    if (!viewerId || ids.length === 0) return new Set<string>();
    const rows = await this.prisma.follow.findMany({
      where: { userId: viewerId, organizationId: { in: ids } },
      select: { organizationId: true },
    });
    return new Set(rows.map((r) => r.organizationId));
  }

  /** Organisation publique : logo, nombre d'abonnés et abonnement du fidèle connecté. */
  private async presentOrganization<
    T extends {
      id: string;
      country?: {
        iso2: string;
        name: string;
        nameEn: string | null;
        currencyCode?: string;
      } | null;
      logoUrl: string | null;
      logo: { originalPath: string } | null;
      _count: { follows: number };
    },
  >(org: T, followed: Set<string | null>, live: Set<string>) {
    const { _count, country, ...rest } = await presentOrganizationLogo(
      this.storage,
      org,
    );
    return {
      ...rest,
      // Nom du pays dans la langue de la requête
      country: country ? localizeName(country, currentLanguage()) : country,
      followerCount: _count.follows,
      followedByMe: followed.has(org.id),
      isLive: live.has(org.id),
    };
  }

  async listOrganizations(
    query: PublicOrganizationsQueryDto,
    viewerId?: string,
  ) {
    const where: Prisma.OrganizationWhereInput = {
      ...visibleChurch,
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
    const followed = await this.followedOrganizations(
      viewerId,
      rows.map((o) => o.id),
    );
    const live = await liveOrganizationIds(
      this.prisma,
      rows.map((o) => o.id),
    );
    return {
      items: await Promise.all(
        rows.map((o) => this.presentOrganization(o, followed, live)),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async findOrganization(slug: string, seed?: string, viewerId?: string) {
    const org = await this.prisma.organization.findFirst({
      where: { ...visibleChurch, slug },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        ...organizationDisplaySelect,
        youtubeChannelUrl: true,
        facebookPageUrl: true,
        tiktokUsername: true,
        country: {
          select: { iso2: true, name: true, nameEn: true, currencyCode: true },
        },
        branches: {
          where: { isActive: true },
          select: { id: true, name: true, city: true, parentId: true },
          orderBy: { createdAt: 'asc' },
        },
        _count: { select: { follows: true } },
      },
    });
    if (!org) throw new NotFoundException('Ministère introuvable.');
    const rows = await this.prisma.series.findMany({
      where: {
        isDraft: false,
        branch: { organizationId: org.id, isActive: true },
        teachings: { some: visibleTeaching() },
      },
      select: {
        id: true,
        title: true,
        type: true,
        language: true,
        branchId: true,
        cover: { select: coverImageSelect },
        teachings: firstVideoEpisode(),
      },
      orderBy: { createdAt: 'desc' },
    });
    const presented = await this.presentOrganization(
      org,
      await this.followedOrganizations(viewerId, [org.id]),
      await liveOrganizationIds(this.prisma, [org.id]),
    );
    // « Nos prédicateurs » : ceux qui ont au moins un enseignement visible dans ce ministère
    const preacherRows = await this.prisma.user.findMany({
      where: {
        teachingsPreached: {
          some: {
            AND: [visibleTeaching(), { branch: { organizationId: org.id } }],
          },
        },
      },
      select: preacherSelect,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const preachers = await Promise.all(
      preacherRows.map((p) => presentPreacher(this.storage, p)),
    );
    const series = await Promise.all(
      rows.map(async ({ cover, teachings, ...s }) => ({
        ...s,
        ...(await resolveCover(this.storage, {
          series: cover,
          video: teachings[0]?.media,
          logoUrl: presented.logoUrl,
        })),
      })),
    );
    return {
      ...presented,
      preachers,
      series: seed ? seededShuffle(series, seed) : series,
    };
  }

  async listTeachings(query: PublicTeachingsQueryDto, viewerId?: string) {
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
          // Enseignements d'un serviteur : ceux de sa chaîne
          ...(query.servantId
            ? {
                branch: {
                  organization: { servantChannel: { id: query.servantId } },
                  ...(query.organizationId
                    ? { organizationId: query.organizationId }
                    : {}),
                },
              }
            : {}),
          title: query.search
            ? { contains: query.search, mode: 'insensitive' }
            : undefined,
        },
        withTheme(query.theme),
        withLanguage(query.language),
        query.genre ? { genre: query.genre } : {},
      ],
    };
    let rows: PublicTeachingRow[];
    let total: number;
    if (query.seed && !query.seriesId && !query.search) {
      // Ordre aléatoire stable ; dans une série, les épisodes restent dans l'ordre de publication,
      // et une recherche garde son ordre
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
    const items = await this.presentMany(rows, viewerId);
    return { items, total, page: query.page, limit: query.limit };
  }

  /** Détail d'un enseignement, avec le lien d'écoute. */
  async findTeaching(id: string, viewerId?: string) {
    const row = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id }] },
      select: publicTeachingSelect,
    });
    if (!row) throw new NotFoundException('Enseignement introuvable.');
    const [item] = await this.presentMany([row], viewerId, true);
    return item;
  }

  /**
   * Séries publiques (ex : `type=DRAMA` pour l'étagère « Dramas ») : au moins un épisode visible,
   * avec pochette, affiche verticale, mention d'âge et nombre d'épisodes visibles.
   */
  async listSeries(query: PublicSeriesQueryDto) {
    const where: Prisma.SeriesWhereInput = {
      AND: [
        visibleSeries(),
        {
          type: query.type,
          branch: query.organizationId
            ? { organizationId: query.organizationId }
            : undefined,
          language: query.language,
          teachings: { some: visibleTeaching() },
        },
      ],
    };
    const select = {
      id: true,
      title: true,
      description: true,
      type: true,
      language: true,
      ageRating: true,
      access: true,
      cover: { select: coverImageSelect },
      poster: { select: posterImageSelect },
      teachings: firstVideoEpisode(),
      _count: { select: { teachings: { where: visibleTeaching() } } },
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
    } satisfies Prisma.SeriesSelect;
    type Row = Prisma.SeriesGetPayload<{ select: typeof select }>;
    let rows: Row[];
    let total: number;
    if (query.seed) {
      const ids = await this.prisma.series.findMany({
        where,
        select: { id: true },
      });
      total = ids.length;
      rows = await seededPage(ids, query.seed, paginate(query), (page) =>
        this.prisma.series.findMany({ where: { id: { in: page } }, select }),
      );
    } else {
      [rows, total] = await this.prisma.$transaction([
        this.prisma.series.findMany({
          where,
          select,
          orderBy: { createdAt: 'desc' },
          ...paginate(query),
        }),
        this.prisma.series.count({ where }),
      ]);
    }
    const items = await Promise.all(
      rows.map(async ({ cover, poster, teachings, _count, branch, ...s }) => {
        const organization = await presentOrganizationLogo(
          this.storage,
          branch.organization,
        );
        return {
          ...s,
          episodeCount: _count.teachings,
          branch: { id: branch.id, name: branch.name, organization },
          posterUrl: await resolvePoster(this.storage, { series: poster }),
          ...(await resolveCover(this.storage, {
            series: cover,
            video: teachings[0]?.media,
            logoUrl: organization.logoUrl,
          })),
        };
      }),
    );
    return { items, total, page: query.page, limit: query.limit };
  }

  async findSeries(id: string, viewerId?: string) {
    const series = await this.prisma.series.findFirst({
      // Série en cours de préparation (envoi groupé pas encore envoyé) : introuvable dans l'app
      where: { AND: [visibleSeries(), { id }] },
      select: {
        id: true,
        title: true,
        description: true,
        type: true,
        language: true,
        ageRating: true,
        access: true,
        cover: { select: coverImageSelect },
        poster: { select: posterImageSelect },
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
                ...organizationServantSelect,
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
    const { cover, poster, ...rest } = series;
    const posterUrl = await resolvePoster(this.storage, { series: poster });
    const { servantChannel, ...orgFields } = rest.branch.organization;
    const servant = await presentServant(
      this.storage,
      { kind: orgFields.kind, servantChannel },
      currentLanguage(),
    );
    const organization = asServantOrganization(
      await presentOrganizationLogo(this.storage, orgFields),
      servant,
    );
    return {
      ...rest,
      servant,
      /** Affiche verticale (drama) ; null sans affiche */
      posterUrl,
      shareCount: (await this.counters.shareCountBySeries([id])).get(id) ?? 0,
      branch: { ...rest.branch, organization },
      // Série : sa couverture → l'image du premier épisode vidéo → le logo du ministère
      ...(await resolveCover(this.storage, {
        series: cover,
        video: rows.find((r) => hasVideoThumbnail(r.media))?.media,
        logoUrl: organization.logoUrl,
      })),
      teachings: await this.presentMany(rows, viewerId),
    };
  }

  /** Durée du média d'un enseignement visible (404 s'il ne l'est pas). */
  private async visibleDuration(teachingId: string) {
    const teaching = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
      select: {
        externalDurationSec: true,
        media: { select: { durationSec: true } },
      },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    return teaching.media?.durationSec ?? teaching.externalDurationSec ?? null;
  }

  /**
   * Enregistre une écoute brute (statistiques), avec ou sans compte ; si la position est
   * fournie, tente aussi de compter une écoute qualifiée.
   */
  async recordListen(
    teachingId: string,
    who: ListenerIdentity,
    secondsListened = 0,
    positionSec?: number,
  ): Promise<QualifyResult> {
    const durationSec = await this.visibleDuration(teachingId);
    await this.prisma.listen.create({
      data: { teachingId, userId: who.userId ?? undefined, secondsListened },
    });
    if (positionSec === undefined) return { qualified: false, counted: false };
    return this.qualifiedListens.record(
      teachingId,
      who,
      positionSec,
      durationSec,
    );
  }

  /**
   * Téléchargement hors ligne réussi (app ou site), avec ou sans compte : compté une fois par
   * personne (compte, sinon appareil, sinon IP) ; l'équipe de l'église qui publie est exclue.
   */
  async recordDownload(
    teachingId: string,
    who: ListenerIdentity,
    language?: string,
  ): Promise<DownloadResult & Partial<DownloadFile>> {
    await this.visibleDuration(teachingId);
    const counted = await this.counters.recordDownload(teachingId, who);
    // Sans `language`, la réponse reste celle d'avant (anciennes apps) ; avec, elle indique le fichier de cette langue
    if (!language) return counted;
    return { ...counted, ...(await this.downloadFile(teachingId, language)) };
  }

  /**
   * Fichier hors ligne de la langue demandée : la version doublée publiée si elle existe, sinon
   * l'original (`language` indique ce qui est renvoyé). Les statistiques restent celles du message.
   */
  private async downloadFile(
    teachingId: string,
    language?: string,
  ): Promise<DownloadFile> {
    const teaching = await this.prisma.teaching.findUnique({
      where: { id: teachingId },
      select: {
        language: true,
        media: {
          select: {
            downloadPath: true,
            downloadSizeBytes: true,
            dubTracks: {
              where: {
                status: DubStatus.READY,
                published: true,
                downloadPath: { not: null },
                ...(language ? { language } : {}),
              },
              take: 1,
              select: {
                language: true,
                downloadPath: true,
                downloadSizeBytes: true,
              },
            },
          },
        },
      },
    });
    const media = teaching?.media;
    const dub = language ? media?.dubTracks[0] : undefined;
    const chosen = dub ?? media;
    return {
      language: dub
        ? dub.language
        : (teaching?.language ?? '').toLowerCase().slice(0, 2) || null,
      downloadUrl: chosen?.downloadPath
        ? await this.storage.signedUrl(chosen.downloadPath)
        : null,
      downloadSize:
        chosen?.downloadSizeBytes != null
          ? Number(chosen.downloadSizeBytes)
          : null,
    };
  }

  /** Écoute qualifiée seule (sans écoute brute) : ≥ 25 % ou ≥ 10 min, une par jour. */
  async qualifyListen(
    teachingId: string,
    who: ListenerIdentity,
    positionSec: number,
  ): Promise<QualifyResult> {
    const durationSec = await this.visibleDuration(teachingId);
    return this.qualifiedListens.record(
      teachingId,
      who,
      positionSec,
      durationSec,
    );
  }

  /**
   * Enseignements encore visibles parmi [ids], présentés comme dans le catalogue
   * (sans lien d'écoute) : historique d'écoute, J'aime, classements, pages Pasteur.
   * `where` ajoute des filtres (thème, ville…).
   */
  async presentVisibleByIds(
    ids: string[],
    viewerId?: string,
    where: Prisma.TeachingWhereInput = {},
  ) {
    if (ids.length === 0) return new Map<string, PresentedTeaching>();
    const rows = await this.prisma.teaching.findMany({
      where: { AND: [visibleTeaching(), { id: { in: ids } }, where] },
      select: publicTeachingSelect,
    });
    const items = await this.presentMany(rows, viewerId);
    return new Map(items.map((t) => [t.id, t]));
  }
}

export type PresentedTeaching = Awaited<
  ReturnType<CatalogService['presentMany']>
>[number];

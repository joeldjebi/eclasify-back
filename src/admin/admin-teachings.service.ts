import {
  HlsPlaylistService,
  hlsPlaybackSelect,
} from '../media/hls/hls-playlist.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  asServantPreacher,
  organizationServantSelect,
  presentServant,
} from '../servants/servant-channel-presenter';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import {
  CommentStatus,
  MediaKind,
  MediaStatus,
  Prisma,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { TeachingCountersService } from '../engagement/teaching-counters.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { teachingThemesSelect, withTheme } from '../teachings/catalog.service';
import {
  coverImageSelect,
  resolveCover,
  videoThumbnailSelect,
} from '../teachings/cover';
import { preacherSelect, presentPreacher } from '../users/preacher';
import { AdminTeachingsQueryDto, ModerateTeachingDto } from './dto/admin.dto';

/** Champs d'un enseignement dans la console (tous statuts, tous ministères). */
export const adminTeachingSelect = {
  id: true,
  title: true,
  status: true,
  publishedAt: true,
  scheduledAt: true,
  createdAt: true,
  hiddenByAdmin: true,
  adminHiddenReason: true,
  adminHiddenAt: true,
  youtubeVideoId: true,
  externalDurationSec: true,
  genre: true,
  ageRating: true,
  access: true,
  awaitingFilmReview: true,
  rightsAttestedAt: true,
  preacher: { select: preacherSelect },
  branch: {
    select: {
      id: true,
      name: true,
      city: true,
      isActive: true,
      organization: {
        select: {
          id: true,
          name: true,
          slug: true,
          verificationStatus: true,
          ...organizationDisplaySelect,
          ...organizationServantSelect,
        },
      },
    },
  },
  series: {
    select: { id: true, title: true, cover: { select: coverImageSelect } },
  },
  media: {
    select: { status: true, durationSec: true, ...videoThumbnailSelect },
  },
  cover: { select: coverImageSelect },
  themes: teachingThemesSelect,
  featured: { select: { position: true } },
  _count: {
    select: {
      likes: true,
      qualifiedListens: true,
      comments: { where: { status: { not: CommentStatus.DELETED } } },
      collectionItems: true,
      reports: true,
    },
  },
} satisfies Prisma.TeachingSelect;

type AdminTeachingRow = Prisma.TeachingGetPayload<{
  select: typeof adminTeachingSelect;
}>;

/** Raisons pour lesquelles un enseignement n'apparaît pas dans l'app (vide : il est visible). */
function hiddenReasons(t: AdminTeachingRow): string[] {
  const reasons: string[] = [];
  if (t.status !== TeachingStatus.PUBLISHED) reasons.push('NOT_PUBLISHED');
  else if (!t.publishedAt || t.publishedAt > new Date())
    reasons.push('SCHEDULED');
  if (t.hiddenByAdmin) reasons.push('HIDDEN_BY_ADMIN');
  if (t.awaitingFilmReview) reasons.push('FILM_REVIEW');
  if (t.media?.status !== MediaStatus.READY && !t.youtubeVideoId)
    reasons.push('MEDIA_NOT_READY');
  if (!t.branch.isActive) reasons.push('BRANCH_INACTIVE');
  if (t.branch.organization.verificationStatus !== VerificationStatus.VERIFIED)
    reasons.push('ORGANIZATION_NOT_VERIFIED');
  return reasons;
}

/** Super Admin : toutes les prédications, modération plateforme. */
@Injectable()
export class AdminTeachingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly counters: TeachingCountersService,
    private readonly hls: HlsPlaylistService,
  ) {}

  /** Présentation commune (liste, détail, mise en avant). */
  async present(t: AdminTeachingRow) {
    const {
      media,
      cover,
      series,
      themes,
      _count,
      preacher,
      featured,
      branch,
      youtubeVideoId,
      externalDurationSec,
      ...rest
    } = t;
    const { servantChannel, ...orgFields } = branch.organization;
    // Console en français : le serviteur de Dieu qui publie (null pour une église)
    const servant = await presentServant(
      this.storage,
      { kind: orgFields.kind, servantChannel },
      'fr',
    );
    const organization = await presentOrganizationLogo(this.storage, orgFields);
    const reasons = hiddenReasons(t);
    return {
      ...rest,
      servant,
      preacher: asServantPreacher(
        await presentPreacher(this.storage, preacher),
        servant,
      ),
      branch: {
        id: branch.id,
        name: branch.name,
        city: branch.city,
        isActive: branch.isActive,
      },
      organization,
      series: series ? { id: series.id, title: series.title } : null,
      themes: themes.map((x) => x.theme),
      mediaKind: youtubeVideoId ? 'VIDEO' : (media?.kind ?? null),
      mediaStatus: youtubeVideoId ? 'READY' : (media?.status ?? null),
      durationSec: media?.durationSec ?? externalDurationSec ?? null,
      /** Vidéo YouTube lue avec le lecteur intégré (null : fichier Eclesify) */
      youtubeVideoId,
      ...(await resolveCover(this.storage, {
        teaching: cover,
        series: series?.cover,
        video: media,
        youtubeVideoId,
        logoUrl: organization.logoUrl,
      })),
      /** Visible dans l'app (catalogue, classements, partages) */
      isPubliclyVisible: reasons.length === 0,
      notVisibleReasons: reasons,
      isHero: Boolean(featured),
      heroPosition: featured?.position ?? null,
      collectionsCount: _count.collectionItems,
      counts: {
        likes: _count.likes,
        qualifiedListens: _count.qualifiedListens,
        comments: _count.comments,
        /** Signalements de fidèles */
        reports: _count.reports,
      },
    };
  }

  async list(query: AdminTeachingsQueryDto) {
    const and: Prisma.TeachingWhereInput[] = [withTheme(query.theme)];
    for (const word of searchWords(query.search)) {
      and.push({ title: { contains: word, mode: 'insensitive' } });
    }
    if (query.status) and.push({ status: query.status });
    if (query.organizationId) {
      and.push({ branch: { organizationId: query.organizationId } });
    }
    if (query.preacherId) and.push({ preacherId: query.preacherId });
    if (query.branchId) and.push({ branchId: query.branchId });
    if (query.seriesId) and.push({ seriesId: query.seriesId });
    if (query.servantId) {
      and.push({
        branch: { organization: { servantChannel: { id: query.servantId } } },
      });
    }
    if (query.reported !== undefined) {
      and.push(
        query.reported ? { reports: { some: {} } } : { reports: { none: {} } },
      );
    }
    if (query.kind) and.push({ media: { kind: MediaKind[query.kind] } });
    if (query.hidden !== undefined) {
      and.push({ hiddenByAdmin: query.hidden });
    }
    if (query.genre) and.push({ genre: query.genre });
    if (query.filmReview !== undefined) {
      and.push({ awaitingFilmReview: query.filmReview });
    }
    if (query.featured !== undefined) {
      const featured: Prisma.TeachingWhereInput = {
        OR: [{ featured: { isNot: null } }, { collectionItems: { some: {} } }],
      };
      and.push(query.featured ? featured : { NOT: featured });
    }
    const where: Prisma.TeachingWhereInput = { AND: and };
    const order = query.order ?? (query.sort === 'title' ? 'asc' : 'desc');
    const orderBy: Prisma.TeachingOrderByWithRelationInput[] =
      query.sort === 'title'
        ? [{ title: order }]
        : query.sort === 'publishedAt'
          ? [{ publishedAt: { sort: order, nulls: 'last' } }]
          : [{ createdAt: order }];
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.teaching.findMany({
        where,
        select: adminTeachingSelect,
        orderBy: [...orderBy, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.teaching.count({ where }),
    ]);
    const ids = rows.map((t) => t.id);
    const [shares, downloads] = await Promise.all([
      this.counters.shareCountByTeaching(ids),
      this.counters.downloadCountByTeaching(ids),
    ]);
    return {
      items: await Promise.all(
        rows.map(async (t) => {
          const item = await this.present(t);
          return {
            ...item,
            counts: {
              ...item.counts,
              /** Liens de partage créés, hors équipe de l'église (comme dans l'app) */
              shares: shares.get(t.id) ?? 0,
              /** Personnes ayant téléchargé hors ligne, hors équipe de l'église */
              downloads: downloads.get(t.id) ?? 0,
            },
          };
        }),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Présente des enseignements dans l'ordre des identifiants donnés (mise en avant). */
  async presentByIds(ids: string[]) {
    if (ids.length === 0) return [];
    const rows = await this.prisma.teaching.findMany({
      where: { id: { in: ids } },
      select: adminTeachingSelect,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return Promise.all(
      ids.flatMap((id) => (byId.has(id) ? [this.present(byId.get(id)!)] : [])),
    );
  }

  /** Détail : aperçu (liens de lecture), statistiques, mise en avant. */
  async findOne(id: string) {
    const row = await this.prisma.teaching.findUnique({
      where: { id },
      select: {
        ...adminTeachingSelect,
        description: true,
        bibleReferences: true,
        reviewNote: true,
        commentsEnabled: true,
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        media: {
          select: {
            status: true,
            durationSec: true,
            streamPath: true,
            videoPath: true,
            ...hlsPlaybackSelect,
            hlsError: true,
            error: true,
            ...videoThumbnailSelect,
          },
        },
        collectionItems: {
          select: { collection: { select: { id: true, title: true } } },
        },
        reports: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            reason: true,
            createdAt: true,
            reporter: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException('Enseignement introuvable.');
    const [listeners, openedShares, startedPlaybacks, completedPlaybacks] =
      await Promise.all([
        this.prisma.$queryRaw<{ n: number }[]>`
          SELECT COUNT(DISTINCT listener_key)::int AS n FROM qualified_listens
          WHERE teaching_id = ${id}::uuid`,
        this.prisma.shareOpen.count({
          where: { selfOpen: false, share: { teachingId: id } },
        }),
        this.prisma.playbackProgress.count({ where: { teachingId: id } }),
        this.prisma.playbackProgress.count({
          where: { teachingId: id, completed: true },
        }),
      ]);
    const { collectionItems, description, bibleReferences, reviewNote } = row;
    const presented = await this.present(row);
    const sign = (path: string | null | undefined) =>
      path ? this.storage.signedUrl(path) : Promise.resolve(null);
    return {
      ...presented,
      description,
      bibleReferences,
      reviewNote,
      commentsEnabled: row.commentsEnabled,
      createdBy: row.createdBy,
      mediaError: row.media?.error ?? null,
      streamUrl: await sign(row.media?.streamPath),
      videoUrl: await sign(row.media?.videoPath),
      ...(await this.hls.present(row.media)),
      hlsStatus: row.media?.hlsStatus ?? null,
      hlsError: row.media?.hlsError ?? null,
      collections: collectionItems.map((c) => c.collection),
      reports: row.reports,
      counts: {
        ...presented.counts,
        uniqueListeners: listeners[0]?.n ?? 0,
        openedShares,
        startedPlaybacks,
        completedPlaybacks,
      },
    };
  }

  /** Masquer (retirer de l'app) ou rétablir un enseignement. */
  async moderate(adminId: string, id: string, dto: ModerateTeachingDto) {
    const teaching = await this.prisma.teaching.findUnique({
      where: { id },
      select: { id: true, branch: { select: { organizationId: true } } },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    const hide = dto.action === 'hide';
    await this.prisma.teaching.update({
      where: { id },
      data: {
        hiddenByAdmin: hide,
        adminHiddenReason: hide ? dto.reason : null,
        adminHiddenAt: hide ? new Date() : null,
      },
    });
    await this.audit.log({
      actorId: adminId,
      action: hide ? 'teaching.admin_hide' : 'teaching.admin_unhide',
      entityType: 'teaching',
      entityId: id,
      data: {
        reason: dto.reason ?? null,
        organizationId: teaching.branch.organizationId,
      },
    });
    return this.findOne(id);
  }

  /**
   * Valider le premier film d'un ministère : ses films, documentaires et dramas en attente
   * deviennent visibles, et les suivants seront publiés sans validation.
   */
  async approveFilm(adminId: string, id: string) {
    const teaching = await this.prisma.teaching.findUnique({
      where: { id },
      select: {
        awaitingFilmReview: true,
        branch: { select: { organizationId: true } },
      },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    if (!teaching.awaitingFilmReview) {
      throw new BadRequestException("Ce contenu n'attend pas de validation.");
    }
    const organizationId = teaching.branch.organizationId;
    const now = new Date();
    const [, released] = await this.prisma.$transaction([
      this.prisma.organization.update({
        where: { id: organizationId },
        data: { filmsApprovedAt: now },
      }),
      this.prisma.teaching.updateMany({
        where: { awaitingFilmReview: true, branch: { organizationId } },
        data: { awaitingFilmReview: false },
      }),
    ]);
    await this.audit.log({
      actorId: adminId,
      action: 'teaching.film_approve',
      entityType: 'teaching',
      entityId: id,
      data: { organizationId, released: released.count },
    });
    return this.findOne(id);
  }

  /** Refuser un film : il revient en brouillon avec le motif, visible par le ministère. */
  async rejectFilm(adminId: string, id: string, note: string) {
    const teaching = await this.prisma.teaching.findUnique({
      where: { id },
      select: {
        awaitingFilmReview: true,
        branch: { select: { organizationId: true } },
      },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    if (!teaching.awaitingFilmReview) {
      throw new BadRequestException("Ce contenu n'attend pas de validation.");
    }
    await this.prisma.teaching.update({
      where: { id },
      data: {
        awaitingFilmReview: false,
        status: TeachingStatus.DRAFT,
        reviewNote: note,
      },
    });
    await this.audit.log({
      actorId: adminId,
      action: 'teaching.film_reject',
      entityType: 'teaching',
      entityId: id,
      data: { note, organizationId: teaching.branch.organizationId },
    });
    return this.findOne(id);
  }
}

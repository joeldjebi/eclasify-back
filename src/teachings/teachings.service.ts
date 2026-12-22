import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { countedComments } from '../comments/comment-rules';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import {
  BranchRoleType,
  ContentGenre,
  MediaKind,
  MediaStatus,
  OrganizationKind,
  Prisma,
  SeriesType,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import {
  EngagementMetricsService,
  teachingScope,
} from '../engagement/engagement-metrics.service';
import { CoverImageService } from '../media/cover-image.service';
import { PUBLISHER_ROLES } from '../media/media.service';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MAX_THEMES_PER_TEACHING } from '../themes/default-themes';
import {
  coverImageSelect,
  posterImageSelect,
  resolveCover,
  resolvePoster,
  videoThumbnailSelect,
} from './cover';
import {
  CreateTeachingDto,
  PublishTeachingDto,
  RejectTeachingDto,
  UpdateTeachingDto,
} from './dto/teaching.dto';
import {
  BranchTeachingsQueryDto,
  OrganizationTeachingsQueryDto,
} from './dto/teachings-query.dto';
import { isManager } from './teaching-access';
import { requireYoutubeVideoId } from './youtube';

const teachingInclude = {
  preacher: {
    select: { id: true, firstName: true, lastName: true, preacherTitle: true },
  },
  themes: {
    orderBy: { theme: { sortOrder: 'asc' } },
    select: {
      theme: {
        select: { id: true, slug: true, name: true, iconKey: true },
      },
    },
  },
  series: {
    select: {
      id: true,
      title: true,
      type: true,
      cover: { select: coverImageSelect },
      poster: { select: posterImageSelect },
    },
  },
  media: {
    select: {
      id: true,
      status: true,
      durationSec: true,
      error: true,
      ...videoThumbnailSelect,
    },
  },
  cover: { select: { id: true, status: true, ...coverImageSelect } },
  poster: { select: { id: true, status: true, ...posterImageSelect } },
  branch: {
    select: {
      id: true,
      name: true,
      organizationId: true,
      organization: { select: organizationDisplaySelect },
    },
  },
} satisfies Prisma.TeachingInclude;

/** Nombre de brouillons proposés à la reprise. */
const MY_DRAFTS_LIMIT = 5;

/** « 2026-12-14 » → date du jour (UTC minuit) ; null efface, undefined ne change rien. */
function toDay(value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value;
  return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

type TeachingRow = Prisma.TeachingGetPayload<{
  include: typeof teachingInclude;
}>;

/** Filtres communs (hors statut) des listes d'enseignements du back-office. */
function teachingFilters(
  branchIds: string[],
  query: BranchTeachingsQueryDto,
): Prisma.TeachingWhereInput {
  const and: Prisma.TeachingWhereInput[] = [{ branchId: { in: branchIds } }];
  for (const word of searchWords(query.search)) {
    const contains = { contains: word, mode: 'insensitive' as const };
    and.push({
      OR: [
        { title: contains },
        { description: contains },
        { preacher: { firstName: contains } },
        { preacher: { lastName: contains } },
        { series: { title: contains } },
      ],
    });
  }
  if (query.seriesId) and.push({ seriesId: query.seriesId });
  if (query.noSeries) and.push({ seriesId: null });
  if (query.themeId) and.push({ themes: { some: { themeId: query.themeId } } });
  if (query.preacherId) and.push({ preacherId: query.preacherId });
  if (query.kind === 'NONE') and.push({ mediaId: null });
  else if (query.kind) and.push({ media: { kind: query.kind } });
  if (query.genre) and.push({ genre: query.genre });
  return { AND: and };
}

/**
 * Statut demandé ; « programmé » = publié à une date future (scheduled=true),
 * scheduled=false écarte les publications programmées.
 */
function statusFilter(
  status: TeachingStatus | undefined,
  scheduled: boolean | undefined,
  now: Date,
): Prisma.TeachingWhereInput {
  const future = {
    status: TeachingStatus.PUBLISHED,
    publishedAt: { gt: now },
  };
  if (scheduled === true) {
    return status && status !== TeachingStatus.PUBLISHED
      ? { id: { in: [] } }
      : future;
  }
  return {
    status,
    ...(scheduled === false ? { NOT: future } : {}),
  };
}

function teachingOrder(
  query: BranchTeachingsQueryDto,
): Prisma.TeachingOrderByWithRelationInput[] {
  const sort = query.sort ?? 'createdAt';
  const order =
    query.order ??
    (sort === 'title' || sort === 'episodeNumber' ? 'asc' : 'desc');
  const field: Prisma.TeachingOrderByWithRelationInput =
    sort === 'publishedAt' || sort === 'episodeNumber'
      ? { [sort]: { sort: order, nulls: 'last' } }
      : { [sort]: order };
  return [field, { createdAt: 'desc' }, { id: 'asc' }];
}

@Injectable()
export class TeachingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly covers: CoverImageService,
    private readonly metrics: EngagementMetricsService,
  ) {}

  /**
   * Réponse du back-office : sans chemins de stockage, avec la pochette que verra l'app
   * (coverUrl carrée, coverWideUrl 16:9, coverSource = origine de l'image).
   */
  private async present(row: TeachingRow) {
    const { media, cover, poster, series, branch, themes, ...rest } = row;
    const { logoUrl } = await presentOrganizationLogo(
      this.storage,
      branch.organization,
    );
    return {
      ...rest,
      themes: themes.map((t) => t.theme),
      series: series
        ? { id: series.id, title: series.title, type: series.type }
        : null,
      media: media
        ? {
            id: media.id,
            kind: media.kind,
            status: media.status,
            durationSec: media.durationSec,
            error: media.error,
          }
        : null,
      cover: cover ? { id: cover.id, status: cover.status } : null,
      poster: poster ? { id: poster.id, status: poster.status } : null,
      /** Affiche verticale (film, documentaire, drama) : celle du contenu, sinon celle du drama */
      posterUrl: await resolvePoster(this.storage, {
        teaching: poster,
        series: series?.poster,
      }),
      branch: {
        id: branch.id,
        name: branch.name,
        organizationId: branch.organizationId,
      },
      ...(await resolveCover(this.storage, {
        teaching: cover,
        series: series?.cover,
        video: media,
        youtubeVideoId: rest.youtubeVideoId,
        logoUrl,
      })),
    };
  }

  private presentAll(rows: TeachingRow[]) {
    return Promise.all(rows.map((r) => this.present(r)));
  }

  // ── Lecture (back-office) ───────────────────

  async listForBranch(
    userId: string,
    branchId: string,
    query: BranchTeachingsQueryDto,
  ) {
    await this.access.assertBranchRole(userId, branchId, ALL_ROLES);
    return this.listIn([branchId], query);
  }

  /**
   * Enseignements des branches accessibles de l'organisation (toutes, ou une branche
   * précise avec ou sans ses sous-branches), avec les mêmes filtres que la liste par branche.
   */
  async listForOrganization(
    userId: string,
    organizationId: string,
    query: OrganizationTeachingsQueryDto,
  ) {
    const accessible = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (accessible.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    let branchIds = accessible;
    if (query.branchId) {
      if (!accessible.includes(query.branchId)) {
        throw new ForbiddenException(
          "Vous n'avez pas les droits sur cette branche.",
        );
      }
      branchIds = query.includeDescendants
        ? (await this.access.descendantIds([query.branchId])).filter((id) =>
            accessible.includes(id),
          )
        : [query.branchId];
    }
    return this.listIn(branchIds, query);
  }

  /** Liste paginée, filtrée et triée, avec les effectifs par statut (mêmes autres filtres). */
  private async listIn(branchIds: string[], query: BranchTeachingsQueryDto) {
    const now = new Date();
    const base = teachingFilters(branchIds, query);
    const where: Prisma.TeachingWhereInput = {
      AND: [base, statusFilter(query.status, query.scheduled, now)],
    };
    const [items, total, byStatus, scheduled] = await Promise.all([
      this.prisma.teaching.findMany({
        where,
        include: teachingInclude,
        orderBy: teachingOrder(query),
        ...paginate(query),
      }),
      this.prisma.teaching.count({ where }),
      this.prisma.teaching.groupBy({
        by: ['status'],
        where: base,
        _count: true,
      }),
      this.prisma.teaching.count({
        where: {
          AND: [base, statusFilter(TeachingStatus.PUBLISHED, true, now)],
        },
      }),
    ]);
    const count = (status: TeachingStatus) =>
      byStatus.find((s) => s.status === status)?._count ?? 0;
    return {
      items: await this.presentAll(items),
      total,
      page: query.page,
      limit: query.limit,
      /** Effectifs par onglet, avec les autres filtres (recherche, série, thème…) */
      counts: {
        ALL: byStatus.reduce((sum, s) => sum + s._count, 0),
        DRAFT: count(TeachingStatus.DRAFT),
        PENDING_APPROVAL: count(TeachingStatus.PENDING_APPROVAL),
        /** Publiés et déjà visibles dans l'app */
        PUBLISHED: count(TeachingStatus.PUBLISHED) - scheduled,
        /** Publiés à une date future */
        SCHEDULED: scheduled,
        ARCHIVED: count(TeachingStatus.ARCHIVED),
      },
    };
  }

  /** Enseignements en attente de validation dans toute l'organisation (ORG_ADMIN). */
  async listPendingForOrganization(userId: string, organizationId: string) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const rows = await this.prisma.teaching.findMany({
      where: {
        status: TeachingStatus.PENDING_APPROVAL,
        branch: { organizationId },
      },
      include: teachingInclude,
      orderBy: { updatedAt: 'asc' },
    });
    return this.presentAll(rows);
  }

  /**
   * Mes messages seuls en cours de préparation dans l'organisation (« Reprendre… ») :
   * brouillons que j'ai créés, hors épisodes d'un envoi groupé, du plus récent au plus ancien.
   */
  async listMyDrafts(userId: string, organizationId: string) {
    const accessible = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (accessible.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    const rows = await this.prisma.teaching.findMany({
      where: {
        branchId: { in: accessible },
        createdById: userId,
        status: TeachingStatus.DRAFT,
        batchDraftId: null,
      },
      select: {
        id: true,
        title: true,
        updatedAt: true,
        reviewNote: true,
        episodeNumber: true,
        branch: { select: { id: true, name: true } },
        series: { select: { id: true, title: true, type: true } },
        media: { select: { kind: true, status: true, durationSec: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: MY_DRAFTS_LIMIT,
    });
    return rows;
  }

  async findOne(userId: string, teachingId: string) {
    const teaching = await this.prisma.teaching.findUniqueOrThrow({
      where: { id: teachingId },
      include: teachingInclude,
    });
    const myRoles = await this.access.assertBranchRole(
      userId,
      teaching.branchId,
      ALL_ROLES,
    );
    const [stats, engagement, commentCount] = await Promise.all([
      this.prisma.listen.aggregate({
        where: { teachingId },
        _count: true,
        _sum: { secondsListened: true },
      }),
      // Depuis la publication, hors équipe de l'église
      this.metrics.totals(new Date(0), teachingScope.teachings([teachingId])),
      this.prisma.comment.count({
        where: { AND: [{ teachingId }, countedComments] },
      }),
    ]);
    return {
      ...(await this.present(teaching)),
      myRoles,
      /** Commentaires visibles (principaux et réponses), comme dans l'app */
      commentCount,
      stats: {
        listens: stats._count,
        secondsListened: stats._sum.secondsListened ?? 0,
        qualifiedListens: engagement.qualifiedListens,
        uniqueListeners: engagement.uniqueListeners,
        likes: engagement.likes,
        shares: engagement.shares,
        openedShares: engagement.openedShares,
        comments: engagement.comments,
        completionRate: engagement.completionRate,
      },
    };
  }

  // ── Écriture ────────────────────────────────

  async create(userId: string, branchId: string, dto: CreateTeachingDto) {
    const myRoles = await this.access.assertBranchRole(
      userId,
      branchId,
      PUBLISHER_ROLES,
    );
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
    });
    if (!branch.isActive) {
      throw new BadRequestException('Cette branche est désactivée.');
    }
    const preacherId = dto.preacherId ?? userId;
    await this.checkPreacher(userId, myRoles, branchId, preacherId);
    await this.checkLinks(branchId, branch.organizationId, dto);
    const themeIds = await this.checkThemes(dto.themeIds);
    const film = await this.filmFields(
      userId,
      branch.organizationId,
      dto,
      dto.seriesId ?? null,
      ContentGenre.MESSAGE,
    );
    // Langue : celle choisie, sinon celle de la série, sinon fr (valeur par défaut en base)
    const language =
      dto.language ??
      (dto.seriesId
        ? (
            await this.prisma.series.findUnique({
              where: { id: dto.seriesId },
              select: { language: true },
            })
          )?.language
        : undefined);

    const teaching = await this.prisma.teaching.create({
      data: {
        branchId,
        preacherId,
        createdById: userId,
        title: dto.title,
        description: dto.description,
        language,
        seriesId: dto.seriesId,
        episodeNumber: dto.seriesId ? dto.episodeNumber : null,
        preachedOn: toDay(dto.preachedOn),
        bibleReferences: dto.bibleReferences ?? [],
        ...contentSource(dto),
        coverId: dto.coverId,
        posterId: dto.posterId,
        ageRating: dto.ageRating,
        access: dto.access,
        ...film,
        commentsEnabled: dto.commentsEnabled,
        themes: themeIds?.length
          ? { create: themeIds.map((themeId) => ({ themeId })) }
          : undefined,
      },
      include: teachingInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'teaching.create',
      entityType: 'teaching',
      entityId: teaching.id,
      data: { title: dto.title, branchId },
    });
    return this.present(teaching);
  }

  async update(userId: string, teachingId: string, dto: UpdateTeachingDto) {
    const { teaching, myRoles } = await this.loadEditable(userId, teachingId);
    if (teaching.status === TeachingStatus.ARCHIVED) {
      throw new BadRequestException(
        'Un enseignement archivé ne peut pas être modifié.',
      );
    }
    if (dto.preacherId && dto.preacherId !== teaching.preacherId) {
      await this.checkPreacher(
        userId,
        myRoles,
        teaching.branchId,
        dto.preacherId,
      );
    }
    await this.checkLinks(
      teaching.branchId,
      teaching.branch.organizationId,
      dto,
    );
    const {
      themeIds: requested,
      preachedOn,
      youtubeUrl: _youtubeUrl,
      mediaId: _mediaId,
      genre: _genre,
      rightsAttested: _rightsAttested,
      ...fields
    } = dto;
    void _youtubeUrl;
    void _mediaId;
    void _genre;
    void _rightsAttested;
    const film = await this.filmFields(
      userId,
      teaching.branch.organizationId,
      dto,
      dto.seriesId !== undefined ? dto.seriesId : teaching.seriesId,
      teaching.genre,
    );
    const themeIds = await this.checkThemes(requested, teachingId);
    // Détaché de sa série : il n'a plus de numéro d'épisode
    if (dto.seriesId === null) fields.episodeNumber = null;
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: {
        ...fields,
        ...contentSource(dto),
        ...film,
        preachedOn: toDay(preachedOn),
        // Remplace la liste des thèmes quand elle est fournie
        themes: themeIds
          ? {
              deleteMany: {},
              create: themeIds.map((themeId) => ({ themeId })),
            }
          : undefined,
      },
      include: teachingInclude,
    });
    // Rattaché à une série en préparation alors qu'il est déjà publié : la série devient visible
    if (
      dto.seriesId &&
      dto.seriesId !== teaching.seriesId &&
      updated.status === TeachingStatus.PUBLISHED
    ) {
      await this.revealSeries(dto.seriesId);
    }
    if (dto.seriesId !== undefined && dto.seriesId !== teaching.seriesId) {
      await this.audit.log({
        actorId: userId,
        action: dto.seriesId
          ? 'teaching.series_attach'
          : 'teaching.series_detach',
        entityType: 'teaching',
        entityId: teachingId,
        data: {
          from: teaching.seriesId,
          to: dto.seriesId,
          episodeNumber: updated.episodeNumber,
        },
      });
    }
    if (
      dto.commentsEnabled !== undefined &&
      dto.commentsEnabled !== teaching.commentsEnabled
    ) {
      await this.audit.log({
        actorId: userId,
        action: dto.commentsEnabled
          ? 'teaching.comments_enable'
          : 'teaching.comments_disable',
        entityType: 'teaching',
        entityId: teachingId,
      });
    }
    return this.present(updated);
  }

  /**
   * Publier : immédiatement ou à une date programmée.
   * Si l'église mère exige une validation, la demande d'un non-administrateur
   * passe en attente (PENDING_APPROVAL).
   */
  async publish(userId: string, teachingId: string, dto: PublishTeachingDto) {
    const { teaching, myRoles } = await this.loadEditable(userId, teachingId);
    const allowedFrom: TeachingStatus[] = [
      TeachingStatus.DRAFT,
      TeachingStatus.ARCHIVED,
    ];
    if (!allowedFrom.includes(teaching.status)) {
      throw new BadRequestException(
        'Seul un brouillon ou un enseignement archivé peut être publié.',
      );
    }
    if (dto.scheduledAt && dto.scheduledAt <= new Date()) {
      throw new BadRequestException(
        'La date de publication programmée doit être dans le futur.',
      );
    }
    const org = await this.checkPublishable(teachingId);

    const needsApproval =
      org.requireContentApproval && !myRoles.includes(BranchRoleType.ORG_ADMIN);
    // Premier film du ministère : publié mais invisible jusqu'à la validation du Super Admin
    const awaitingFilmReview = needsFilmReview(teaching.genre, org);

    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: needsApproval
        ? {
            status: TeachingStatus.PENDING_APPROVAL,
            scheduledAt: dto.scheduledAt ?? null,
            reviewNote: null,
          }
        : {
            status: TeachingStatus.PUBLISHED,
            scheduledAt: dto.scheduledAt ?? null,
            publishedAt: dto.scheduledAt ?? new Date(),
            reviewNote: null,
            awaitingFilmReview,
          },
      include: teachingInclude,
    });
    if (!needsApproval) await this.revealSeries(updated.seriesId);
    await this.audit.log({
      actorId: userId,
      action: needsApproval ? 'teaching.submit' : 'teaching.publish',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return this.present(updated);
  }

  /** Valider un enseignement en attente (administrateur de l'organisation). */
  async approve(userId: string, teachingId: string) {
    const teaching = await this.loadPending(userId, teachingId);
    const org = await this.checkPublishable(teachingId);
    const now = new Date();
    const publishedAt =
      teaching.scheduledAt && teaching.scheduledAt > now
        ? teaching.scheduledAt
        : now;
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: {
        status: TeachingStatus.PUBLISHED,
        publishedAt,
        approvedById: userId,
        approvedAt: now,
        reviewNote: null,
        awaitingFilmReview: needsFilmReview(teaching.genre, org),
      },
      include: teachingInclude,
    });
    await this.revealSeries(updated.seriesId);
    await this.audit.log({
      actorId: userId,
      action: 'teaching.approve',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return this.present(updated);
  }

  /** Refuser un enseignement en attente : il revient en brouillon avec un motif. */
  async reject(userId: string, teachingId: string, dto: RejectTeachingDto) {
    await this.loadPending(userId, teachingId);
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: { status: TeachingStatus.DRAFT, reviewNote: dto.note },
      include: teachingInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'teaching.reject',
      entityType: 'teaching',
      entityId: teachingId,
      data: { note: dto.note },
    });
    return this.present(updated);
  }

  /** Retirer un enseignement de la publication. */
  async archive(userId: string, teachingId: string) {
    await this.loadEditable(userId, teachingId);
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: { status: TeachingStatus.ARCHIVED },
      include: teachingInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'teaching.archive',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return this.present(updated);
  }

  /** Une série préparée par l'envoi groupé devient visible dès qu'un de ses épisodes est publié. */
  private async revealSeries(seriesId: string | null) {
    if (!seriesId) return;
    await this.prisma.series.updateMany({
      where: { id: seriesId, isDraft: true },
      data: { isDraft: false },
    });
  }

  // ── Règles ──────────────────────────────────

  /** Le prédicateur de l'enseignement, ou un responsable de la branche. */
  private async loadEditable(userId: string, teachingId: string) {
    const teaching = await this.prisma.teaching.findUniqueOrThrow({
      where: { id: teachingId },
      include: { branch: true },
    });
    const myRoles = await this.access.assertBranchRole(
      userId,
      teaching.branchId,
      PUBLISHER_ROLES,
    );
    if (!isManager(myRoles) && teaching.preacherId !== userId) {
      throw new ForbiddenException(
        'Seul le prédicateur ou un responsable de la branche peut modifier cet enseignement.',
      );
    }
    return { teaching, myRoles };
  }

  private async loadPending(userId: string, teachingId: string) {
    const teaching = await this.prisma.teaching.findUniqueOrThrow({
      where: { id: teachingId },
      include: { branch: true },
    });
    await this.access.assertOrgRole(userId, teaching.branch.organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    if (teaching.status !== TeachingStatus.PENDING_APPROVAL) {
      throw new BadRequestException("Cet enseignement n'est pas en attente.");
    }
    return teaching;
  }

  /** Désigner un autre prédicateur est réservé aux responsables ; il doit servir dans la branche. */
  private async checkPreacher(
    userId: string,
    myRoles: BranchRoleType[],
    branchId: string,
    preacherId: string,
  ) {
    if (preacherId === userId) return;
    if (!isManager(myRoles)) {
      throw new ForbiddenException(
        'Seul un responsable peut publier au nom d’un autre prédicateur.',
      );
    }
    const roles = await this.access.rolesOnBranch(preacherId, branchId);
    if (!roles.some((r) => PUBLISHER_ROLES.includes(r))) {
      throw new BadRequestException(
        "Ce prédicateur n'a pas de rôle dans cette branche.",
      );
    }
  }

  /**
   * Thèmes demandés : 3 au maximum, existants et actifs (un thème désactivé déjà rattaché
   * à l'enseignement peut être conservé). Renvoie undefined si la liste n'est pas fournie.
   */
  private async checkThemes(themeIds?: string[], teachingId?: string) {
    if (themeIds === undefined) return undefined;
    if (themeIds.length > MAX_THEMES_PER_TEACHING) {
      throw new BadRequestException('Trois thèmes au maximum.');
    }
    if (themeIds.length === 0) return [];
    const found = await this.prisma.theme.findMany({
      where: {
        id: { in: themeIds },
        OR: [
          { isActive: true },
          ...(teachingId ? [{ teachings: { some: { teachingId } } }] : []),
        ],
      },
      select: { id: true },
    });
    if (found.length !== new Set(themeIds).size) {
      throw new BadRequestException('Thème inconnu ou désactivé.');
    }
    return themeIds;
  }

  /** Audio, couverture et série doivent appartenir à la même organisation / branche. */
  /**
   * Genre et attestation des droits. DRAMA : déduit d'une série DRAMA (et réservé à ses épisodes) ;
   * quitter un drama ramène l'épisode au genre MESSAGE. Films, documentaires, dramas : ministères seulement.
   */
  private async filmFields(
    userId: string,
    organizationId: string,
    dto: { genre?: ContentGenre; rightsAttested?: boolean; seriesId?: string | null },
    seriesId: string | null,
    current: ContentGenre,
  ): Promise<{
    genre?: ContentGenre;
    rightsAttestedAt?: Date | null;
    rightsAttestedById?: string | null;
  }> {
    const data: {
      genre?: ContentGenre;
      rightsAttestedAt?: Date | null;
      rightsAttestedById?: string | null;
    } = {};
    const seriesType = seriesId
      ? (
          await this.prisma.series.findUnique({
            where: { id: seriesId },
            select: { type: true },
          })
        )?.type
      : undefined;
    let genre = dto.genre;
    if (seriesType === SeriesType.DRAMA) {
      genre = ContentGenre.DRAMA;
    } else if (genre === ContentGenre.DRAMA) {
      throw new BadRequestException(
        'Un épisode de drama doit appartenir à un drama.',
      );
    } else if (
      genre === undefined &&
      dto.seriesId !== undefined &&
      current === ContentGenre.DRAMA
    ) {
      genre = ContentGenre.MESSAGE;
    }
    if (genre !== undefined && genre !== current) data.genre = genre;
    if (genre && genre !== ContentGenre.MESSAGE) {
      const org = await this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { kind: true },
      });
      if (org.kind !== OrganizationKind.CHURCH) {
        throw new BadRequestException(
          'Les films, documentaires et dramas sont réservés aux ministères.',
        );
      }
    }
    if (dto.rightsAttested !== undefined) {
      data.rightsAttestedAt = dto.rightsAttested ? new Date() : null;
      data.rightsAttestedById = dto.rightsAttested ? userId : null;
    }
    return data;
  }

  private async checkLinks(
    branchId: string,
    organizationId: string,
    dto: {
      mediaId?: string | null;
      coverId?: string | null;
      posterId?: string | null;
      seriesId?: string | null;
    },
  ) {
    if (dto.mediaId) {
      const media = await this.prisma.mediaFile.findUnique({
        where: { id: dto.mediaId },
      });
      if (
        !media ||
        media.organizationId !== organizationId ||
        (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
      ) {
        throw new BadRequestException('Fichier audio ou vidéo invalide.');
      }
    }
    if (dto.coverId) {
      const cover = await this.prisma.mediaFile.findUnique({
        where: { id: dto.coverId },
      });
      if (
        !cover ||
        cover.organizationId !== organizationId ||
        cover.kind !== MediaKind.IMAGE
      ) {
        throw new BadRequestException('Image de couverture invalide.');
      }
      // Versions carrée et 16:9 de la pochette (créées une seule fois)
      await this.covers.ensureVariants(cover.id);
    }
    if (dto.posterId) {
      const poster = await this.prisma.mediaFile.findUnique({
        where: { id: dto.posterId },
      });
      if (
        !poster ||
        poster.organizationId !== organizationId ||
        poster.kind !== MediaKind.IMAGE
      ) {
        throw new BadRequestException("Image de l'affiche invalide.");
      }
      // Affiche verticale 2:3 (créée une seule fois)
      await this.covers.ensurePoster(poster.id);
    }
    if (dto.seriesId) {
      const series = await this.prisma.series.findUnique({
        where: { id: dto.seriesId },
      });
      if (!series || series.branchId !== branchId) {
        throw new BadRequestException(
          'La série doit appartenir à la même branche.',
        );
      }
    }
  }

  /** Ministère vérifié, branche active, audio prêt. */
  private async checkPublishable(teachingId: string) {
    const teaching = await this.prisma.teaching.findUniqueOrThrow({
      where: { id: teachingId },
      include: {
        media: true,
        cover: true,
        series: { select: { type: true } },
        branch: { include: { organization: true } },
      },
    });
    const org = teaching.branch.organization;
    if (org.verificationStatus !== VerificationStatus.VERIFIED) {
      throw new ForbiddenException(
        'Le ministère doit être vérifié par Eclesify avant de publier.',
      );
    }
    if (!teaching.branch.isActive) {
      throw new BadRequestException('Cette branche est désactivée.');
    }
    if (!teaching.media && !teaching.youtubeVideoId) {
      throw new BadRequestException(
        'Ajoutez un fichier audio avant de publier.',
      );
    }
    if (teaching.media && teaching.media.status !== MediaStatus.READY) {
      throw new BadRequestException(
        teaching.media.status === MediaStatus.FAILED
          ? "Le fichier audio n'a pas pu être traité : envoyez-en un autre."
          : 'Le fichier audio est encore en cours de traitement.',
      );
    }
    if (teaching.cover && teaching.cover.status !== MediaStatus.READY) {
      throw new BadRequestException("L'image de couverture n'est pas prête.");
    }
    if (teaching.genre !== ContentGenre.MESSAGE) {
      if (teaching.media?.kind !== MediaKind.VIDEO && !teaching.youtubeVideoId) {
        throw new BadRequestException(
          'Un film, un documentaire ou un drama doit être une vidéo.',
        );
      }
      if (!teaching.ageRating) {
        throw new BadRequestException(
          "Choisissez la mention d'âge avant de publier.",
        );
      }
      if (!teaching.rightsAttestedAt) {
        throw new BadRequestException(
          'Attestez que votre ministère détient les droits de diffusion avant de publier.',
        );
      }
      if (
        teaching.genre === ContentGenre.DRAMA &&
        teaching.series?.type !== SeriesType.DRAMA
      ) {
        throw new BadRequestException(
          'Un épisode de drama doit appartenir à un drama.',
        );
      }
    }
    return org;
  }
}

/**
 * Contenu du message : un fichier OU une vidéo YouTube. Envoyer l'un retire l'autre ;
 * rien n'est modifié si aucun des deux n'est fourni.
 */
function contentSource(dto: {
  mediaId?: string | null;
  youtubeUrl?: string | null;
}): { mediaId?: string | null; youtubeVideoId?: string | null } {
  if (dto.youtubeUrl !== undefined) {
    const youtubeVideoId = requireYoutubeVideoId(dto.youtubeUrl);
    if (youtubeVideoId) return { youtubeVideoId, mediaId: null };
    if (dto.mediaId === undefined) return { youtubeVideoId: null };
  }
  if (dto.mediaId !== undefined) {
    return dto.mediaId
      ? { mediaId: dto.mediaId, youtubeVideoId: null }
      : { mediaId: null };
  }
  return {};
}

/** Premier film, documentaire ou drama d'un ministère : invisible tant que le Super Admin ne l'a pas validé. */
function needsFilmReview(
  genre: ContentGenre,
  org: { filmsApprovedAt: Date | null },
): boolean {
  return genre !== ContentGenre.MESSAGE && !org.filmsApprovedAt;
}

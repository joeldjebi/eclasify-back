import { BadRequestException, Injectable } from '@nestjs/common';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { searchWords } from '../common/dto/sort-query';
import {
  MediaKind,
  MediaStatus,
  OrganizationKind,
  Prisma,
  SeriesType,
  TeachingStatus,
} from '../generated/prisma/client';
import { CoverImageService } from '../media/cover-image.service';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { firstVideoEpisode } from './catalog.service';
import {
  coverImageSelect,
  posterImageSelect,
  resolveCover,
  resolvePoster,
} from './cover';
import {
  CreateSeriesDto,
  ReorderEpisodesDto,
  SeriesQueryDto,
  UpdateSeriesDto,
} from './dto/series.dto';
import { MANAGER_ROLES } from './teaching-access';

const seriesInclude = {
  _count: { select: { teachings: true } },
  cover: { select: coverImageSelect },
  poster: { select: posterImageSelect },
  teachings: firstVideoEpisode(),
  branch: {
    select: { organization: { select: organizationDisplaySelect } },
  },
} satisfies Prisma.SeriesInclude;

type SeriesRow = Prisma.SeriesGetPayload<{ include: typeof seriesInclude }>;

@Injectable()
export class SeriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly covers: CoverImageService,
  ) {}

  /** Série vue du back-office, avec la pochette que verra l'app (série → 1er épisode vidéo → logo). */
  private async present(row: SeriesRow) {
    const { cover, poster, teachings, branch, ...rest } = row;
    const { logoUrl } = await presentOrganizationLogo(
      this.storage,
      branch.organization,
    );
    return {
      ...rest,
      /** Affiche verticale (drama) ; null sans affiche */
      posterUrl: await resolvePoster(this.storage, { series: poster }),
      ...(await resolveCover(this.storage, {
        series: cover,
        video: teachings[0]?.media,
        logoUrl,
      })),
    };
  }

  async list(userId: string, branchId: string, query: SeriesQueryDto = {}) {
    await this.access.assertBranchRole(userId, branchId, ALL_ROLES);
    const sort = query.sort ?? 'createdAt';
    const order = query.order ?? (sort === 'title' ? 'asc' : 'desc');
    const rows = await this.prisma.series.findMany({
      where: {
        branchId,
        type: query.type,
        AND: searchWords(query.search).map((w) => ({
          OR: [
            { title: { contains: w, mode: 'insensitive' as const } },
            { description: { contains: w, mode: 'insensitive' as const } },
          ],
        })),
      },
      include: seriesInclude,
      orderBy: [
        sort === 'teachings'
          ? { teachings: { _count: order } }
          : { [sort]: order },
        { createdAt: 'desc' },
      ],
    });
    const episodes = await this.episodeInfo(rows.map((r) => r.id));
    return Promise.all(
      rows.map(async (r) => ({
        ...(await this.present(r)),
        ...episodes(r.id),
      })),
    );
  }

  /**
   * Pour chaque série : dernier épisode (numéro le plus élevé, hors archives), dont le
   * prédicateur et les thèmes servent de valeurs par défaut au suivant, et numéro proposé
   * pour le prochain épisode (le plus grand numéro + 1).
   */
  private async episodeInfo(seriesIds: string[]) {
    if (seriesIds.length === 0) return () => ({});
    const [maxima, lasts] = await Promise.all([
      this.prisma.teaching.groupBy({
        by: ['seriesId'],
        where: { seriesId: { in: seriesIds } },
        _max: { episodeNumber: true },
        _count: true,
      }),
      this.prisma.teaching.findMany({
        where: {
          seriesId: { in: seriesIds },
          status: { not: TeachingStatus.ARCHIVED },
        },
        distinct: ['seriesId'],
        orderBy: [
          { seriesId: 'asc' },
          { episodeNumber: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
        ],
        select: {
          id: true,
          seriesId: true,
          title: true,
          episodeNumber: true,
          status: true,
          publishedAt: true,
          createdAt: true,
          preacherId: true,
          themes: { select: { themeId: true } },
        },
      }),
    ]);
    return (seriesId: string) => {
      const max = maxima.find((m) => m.seriesId === seriesId);
      const last = lasts.find((l) => l.seriesId === seriesId);
      const highest = Math.max(max?._max.episodeNumber ?? 0, 0);
      return {
        nextEpisodeNumber: (highest || (max?._count ?? 0)) + 1,
        lastEpisode: last
          ? {
              id: last.id,
              title: last.title,
              episodeNumber: last.episodeNumber,
              status: last.status,
              publishedAt: last.publishedAt,
              createdAt: last.createdAt,
              preacherId: last.preacherId,
              themeIds: last.themes.map((t) => t.themeId),
            }
          : null,
      };
    };
  }

  /** Supprimer une série vide (responsable de la branche) ; ses épisodes doivent d'abord être retirés. */
  async remove(userId: string, seriesId: string) {
    const series = await this.prisma.series.findUniqueOrThrow({
      where: { id: seriesId },
      include: { _count: { select: { teachings: true } } },
    });
    await this.access.assertBranchRole(userId, series.branchId, MANAGER_ROLES);
    if (series._count.teachings > 0) {
      throw new BadRequestException(
        'Cette série contient encore des enseignements : retirez-les ou archivez-les dans une autre série avant de la supprimer.',
      );
    }
    await this.prisma.series.delete({ where: { id: seriesId } });
    await this.audit.log({
      actorId: userId,
      action: 'series.delete',
      entityType: 'series',
      entityId: seriesId,
      data: { title: series.title, branchId: series.branchId },
    });
  }

  /**
   * Réordonner les épisodes : numéros 1, 2, 3… dans l'ordre donné.
   * La liste doit contenir exactement les enseignements de la série (archivés compris).
   */
  async reorderEpisodes(
    userId: string,
    seriesId: string,
    dto: ReorderEpisodesDto,
  ) {
    const series = await this.prisma.series.findUniqueOrThrow({
      where: { id: seriesId },
      include: { teachings: { select: { id: true } } },
    });
    await this.access.assertBranchRole(userId, series.branchId, MANAGER_ROLES);
    const current = new Set(series.teachings.map((t) => t.id));
    if (
      dto.teachingIds.length !== current.size ||
      dto.teachingIds.some((id) => !current.has(id))
    ) {
      throw new BadRequestException(
        'La liste doit contenir exactement les enseignements de la série.',
      );
    }
    await this.prisma.$transaction(
      dto.teachingIds.map((id, i) =>
        this.prisma.teaching.update({
          where: { id },
          data: { episodeNumber: i + 1 },
        }),
      ),
    );
    await this.audit.log({
      actorId: userId,
      action: 'series.reorder',
      entityType: 'series',
      entityId: seriesId,
      data: { count: dto.teachingIds.length },
    });
    return { seriesId, teachingIds: dto.teachingIds };
  }

  async create(userId: string, branchId: string, dto: CreateSeriesDto) {
    await this.access.assertBranchRole(userId, branchId, MANAGER_ROLES);
    await this.checkCover(branchId, dto.coverId);
    await this.checkPoster(branchId, dto.posterId);
    if (dto.type === SeriesType.DRAMA) await this.checkMinistry(branchId);
    const { draft, ...fields } = dto;
    const series = await this.prisma.series.create({
      data: { ...fields, isDraft: draft ?? false, branchId },
      include: seriesInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'series.create',
      entityType: 'series',
      entityId: series.id,
      data: { title: dto.title, draft: draft ?? false },
    });
    return {
      ...(await this.present(series)),
      nextEpisodeNumber: 1,
      lastEpisode: null,
    };
  }

  async update(userId: string, seriesId: string, dto: UpdateSeriesDto) {
    const series = await this.prisma.series.findUniqueOrThrow({
      where: { id: seriesId },
    });
    await this.access.assertBranchRole(userId, series.branchId, MANAGER_ROLES);
    await this.checkCover(series.branchId, dto.coverId);
    await this.checkPoster(series.branchId, dto.posterId);
    if (dto.type === SeriesType.DRAMA && series.type !== SeriesType.DRAMA) {
      await this.checkMinistry(series.branchId);
    }
    const updated = await this.prisma.series.update({
      where: { id: seriesId },
      data: dto,
      include: seriesInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'series.update',
      entityType: 'series',
      entityId: seriesId,
      data: { fields: Object.keys(dto) },
    });
    return this.present(updated);
  }

  /** La couverture doit être une image prête de la même organisation ; ses versions recadrées sont créées. */
  private async checkCover(branchId: string, coverId?: string | null) {
    if (!coverId) return;
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
    });
    const cover = await this.prisma.mediaFile.findUnique({
      where: { id: coverId },
    });
    if (
      !cover ||
      cover.organizationId !== branch.organizationId ||
      cover.kind !== MediaKind.IMAGE ||
      cover.status !== MediaStatus.READY
    ) {
      throw new BadRequestException('Image de couverture invalide.');
    }
    await this.covers.ensureVariants(cover.id);
  }

  /** Affiche verticale d'un drama : image prête de la même organisation ; sa version 2:3 est créée. */
  private async checkPoster(branchId: string, posterId?: string | null) {
    if (!posterId) return;
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
    });
    const poster = await this.prisma.mediaFile.findUnique({
      where: { id: posterId },
    });
    if (
      !poster ||
      poster.organizationId !== branch.organizationId ||
      poster.kind !== MediaKind.IMAGE ||
      poster.status !== MediaStatus.READY
    ) {
      throw new BadRequestException("Image de l'affiche invalide.");
    }
    await this.covers.ensurePoster(poster.id);
  }

  /** Films, documentaires et dramas : réservés aux ministères (pas aux chaînes de serviteur). */
  private async checkMinistry(branchId: string) {
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: { organization: { select: { kind: true } } },
    });
    if (branch.organization.kind !== OrganizationKind.CHURCH) {
      throw new BadRequestException(
        'Les films, documentaires et dramas sont réservés aux ministères.',
      );
    }
  }
}

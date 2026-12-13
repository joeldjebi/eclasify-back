import { BadRequestException, Injectable } from '@nestjs/common';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { MediaKind, MediaStatus, Prisma } from '../generated/prisma/client';
import { CoverImageService } from '../media/cover-image.service';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { firstVideoEpisode } from './catalog.service';
import { coverImageSelect, resolveCover } from './cover';
import { CreateSeriesDto, UpdateSeriesDto } from './dto/series.dto';
import { MANAGER_ROLES } from './teaching-access';

const seriesInclude = {
  _count: { select: { teachings: true } },
  cover: { select: coverImageSelect },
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
    const { cover, teachings, branch, ...rest } = row;
    const { logoUrl } = await presentOrganizationLogo(
      this.storage,
      branch.organization,
    );
    return {
      ...rest,
      ...(await resolveCover(this.storage, {
        series: cover,
        video: teachings[0]?.media,
        logoUrl,
      })),
    };
  }

  async list(userId: string, branchId: string) {
    await this.access.assertBranchRole(userId, branchId, ALL_ROLES);
    const rows = await this.prisma.series.findMany({
      where: { branchId },
      include: seriesInclude,
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(rows.map((r) => this.present(r)));
  }

  async create(userId: string, branchId: string, dto: CreateSeriesDto) {
    await this.access.assertBranchRole(userId, branchId, MANAGER_ROLES);
    await this.checkCover(branchId, dto.coverId);
    const series = await this.prisma.series.create({
      data: { ...dto, branchId },
      include: seriesInclude,
    });
    await this.audit.log({
      actorId: userId,
      action: 'series.create',
      entityType: 'series',
      entityId: series.id,
      data: { title: dto.title },
    });
    return this.present(series);
  }

  async update(userId: string, seriesId: string, dto: UpdateSeriesDto) {
    const series = await this.prisma.series.findUniqueOrThrow({
      where: { id: seriesId },
    });
    await this.access.assertBranchRole(userId, series.branchId, MANAGER_ROLES);
    await this.checkCover(series.branchId, dto.coverId);
    const updated = await this.prisma.series.update({
      where: { id: seriesId },
      data: dto,
      include: seriesInclude,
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
}

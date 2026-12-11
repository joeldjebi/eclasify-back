import { BadRequestException, Injectable } from '@nestjs/common';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { MediaKind, MediaStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSeriesDto, UpdateSeriesDto } from './dto/series.dto';
import { MANAGER_ROLES } from './teaching-access';

@Injectable()
export class SeriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(userId: string, branchId: string) {
    await this.access.assertBranchRole(userId, branchId, ALL_ROLES);
    return this.prisma.series.findMany({
      where: { branchId },
      include: { _count: { select: { teachings: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(userId: string, branchId: string, dto: CreateSeriesDto) {
    await this.access.assertBranchRole(userId, branchId, MANAGER_ROLES);
    await this.checkCover(branchId, dto.coverId);
    const series = await this.prisma.series.create({
      data: { ...dto, branchId },
    });
    await this.audit.log({
      actorId: userId,
      action: 'series.create',
      entityType: 'series',
      entityId: series.id,
      data: { title: dto.title },
    });
    return series;
  }

  async update(userId: string, seriesId: string, dto: UpdateSeriesDto) {
    const series = await this.prisma.series.findUniqueOrThrow({
      where: { id: seriesId },
    });
    await this.access.assertBranchRole(userId, series.branchId, MANAGER_ROLES);
    await this.checkCover(series.branchId, dto.coverId);
    return this.prisma.series.update({ where: { id: seriesId }, data: dto });
  }

  /** La couverture doit être une image prête de la même organisation. */
  private async checkCover(branchId: string, coverId?: string) {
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
  }
}

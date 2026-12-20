import { ConflictException, Injectable } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  BranchRoleType,
  OrganizationKind,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { ServantChurchService } from '../servants/servant-church.service';
import { AdminOrganizationsQueryDto } from './dto/admin-organizations-query.dto';
import { AdminUpdateOrganizationDto } from './dto/admin-update-organization.dto';
import { SetVerificationDto } from './dto/set-verification.dto';
import { presentOrganizationLogo } from './organization-logo';

@Injectable()
export class AdminOrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly servants: ServantChurchService,
  ) {}

  async list(query: AdminOrganizationsQueryDto) {
    const where: Prisma.OrganizationWhereInput = {
      // Les chaînes de serviteurs se gèrent depuis la liste des serviteurs
      kind: OrganizationKind.CHURCH,
      verificationStatus: query.status,
      country: query.country
        ? { iso2: query.country.toUpperCase() }
        : undefined,
      name: query.search
        ? { contains: query.search, mode: 'insensitive' }
        : undefined,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.organization.findMany({
        where,
        include: {
          country: { select: { iso2: true, name: true } },
          _count: { select: { branches: true } },
          logo: { select: { originalPath: true } },
        },
        orderBy: [
          query.sort === 'name'
            ? { name: query.order ?? 'asc' }
            : { createdAt: query.order ?? 'desc' },
          { id: 'asc' },
        ],
        ...paginate(query),
      }),
      this.prisma.organization.count({ where }),
    ]);
    const items = await Promise.all(
      rows.map((o) => presentOrganizationLogo(this.storage, o)),
    );
    return { items, total, page: query.page, limit: query.limit };
  }

  async findOne(id: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({
      where: { id },
      include: {
        country: { select: { iso2: true, name: true } },
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
          },
        },
        branches: {
          select: {
            id: true,
            name: true,
            city: true,
            address: true,
            parentId: true,
            isActive: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        documents: true,
        logo: { select: { originalPath: true } },
      },
    });
    const admins = await this.prisma.branchRole.findMany({
      where: {
        role: BranchRoleType.ORG_ADMIN,
        branch: { organizationId: id, parentId: null },
      },
      select: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
          },
        },
      },
    });
    return {
      ...(await presentOrganizationLogo(this.storage, org)),
      admins: admins.map((a) => a.user),
    };
  }

  /** La chaîne d'un serviteur n'est pas modifiable ici : son statut suit celui du serviteur. */
  private async assertChurch(id: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id },
      select: { kind: true },
    });
    if (org && org.kind !== OrganizationKind.CHURCH) {
      throw new ConflictException(
        'Cette chaîne est celle d’un serviteur de Dieu : elle se gère depuis sa fiche de serviteur.',
      );
    }
  }

  /** Corriger les informations d'un ministère (sigle). */
  async update(adminId: string, id: string, dto: AdminUpdateOrganizationDto) {
    await this.assertChurch(id);
    await this.prisma.organization.update({ where: { id }, data: dto });
    await this.audit.log({
      actorId: adminId,
      action: 'organization.admin_update',
      entityType: 'organization',
      entityId: id,
      data: { ...dto },
    });
    return this.findOne(id);
  }

  /** Vérifier, refuser, suspendre ou remettre en attente un ministère. */
  async setVerification(adminId: string, id: string, dto: SetVerificationDto) {
    await this.assertChurch(id);
    const org = await this.prisma.organization.update({
      where: { id },
      data: {
        verificationStatus: dto.status,
        verificationNote: dto.note ?? null,
        verifiedAt:
          dto.status === VerificationStatus.VERIFIED ? new Date() : null,
      },
    });
    await this.audit.log({
      actorId: adminId,
      action: 'organization.verification',
      entityType: 'organization',
      entityId: id,
      data: { status: dto.status, note: dto.note ?? null },
    });
    // Église remise en état (après un refus) : ses responsables et prédicateurs n'ont plus de profil solo
    if (dto.status !== VerificationStatus.REJECTED) {
      await this.servants.enforceForOrganization(id);
    }
    return org;
  }
}

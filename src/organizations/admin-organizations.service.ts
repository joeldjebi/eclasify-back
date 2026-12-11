import { Injectable } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  BranchRoleType,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminOrganizationsQueryDto } from './dto/admin-organizations-query.dto';
import { SetVerificationDto } from './dto/set-verification.dto';

@Injectable()
export class AdminOrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: AdminOrganizationsQueryDto) {
    const where: Prisma.OrganizationWhereInput = {
      verificationStatus: query.status,
      country: query.country
        ? { iso2: query.country.toUpperCase() }
        : undefined,
      name: query.search
        ? { contains: query.search, mode: 'insensitive' }
        : undefined,
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.organization.findMany({
        where,
        include: {
          country: { select: { iso2: true, name: true } },
          _count: { select: { branches: true } },
        },
        orderBy: { createdAt: 'desc' },
        ...paginate(query),
      }),
      this.prisma.organization.count({ where }),
    ]);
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
            parentId: true,
            isActive: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        documents: true,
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
    return { ...org, admins: admins.map((a) => a.user) };
  }

  /** Vérifier, refuser, suspendre ou remettre en attente un ministère. */
  async setVerification(adminId: string, id: string, dto: SetVerificationDto) {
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
    return org;
  }
}

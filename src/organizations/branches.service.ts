import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessService, ALL_ROLES } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { BranchRoleType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBranchDto } from './dto/create-branch.dto';
import { UpdateBranchDto } from './dto/update-branch.dto';

const branchSelect = {
  id: true,
  organizationId: true,
  parentId: true,
  name: true,
  city: true,
  address: true,
  isActive: true,
  createdAt: true,
  _count: { select: { children: true, roles: true } },
} as const;

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /** Branches accessibles à l'utilisateur, à plat (parentId permet de reconstruire l'arbre). */
  async list(userId: string, organizationId: string) {
    const ids = await this.access.accessibleBranchIds(userId, organizationId);
    if (ids.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    return this.prisma.branch.findMany({
      where: { id: { in: ids } },
      select: branchSelect,
      orderBy: [{ createdAt: 'asc' }],
    });
  }

  async findOne(userId: string, branchId: string) {
    const myRoles = await this.access.assertBranchRole(
      userId,
      branchId,
      ALL_ROLES,
    );
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: branchSelect,
    });
    return { ...branch, myRoles };
  }

  async create(userId: string, organizationId: string, dto: CreateBranchDto) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const parentId =
      dto.parentId ?? (await this.access.mainBranch(organizationId)).id;
    const parent = await this.prisma.branch.findUnique({
      where: { id: parentId },
    });
    if (!parent || parent.organizationId !== organizationId) {
      throw new BadRequestException(
        "La branche parente n'appartient pas à cette organisation.",
      );
    }
    if (!parent.isActive) {
      throw new BadRequestException('La branche parente est désactivée.');
    }

    const branch = await this.prisma.branch.create({
      data: {
        organizationId,
        parentId,
        name: dto.name,
        city: dto.city,
        address: dto.address,
      },
      select: branchSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'branch.create',
      entityType: 'branch',
      entityId: branch.id,
      data: { ...dto, parentId },
    });
    return branch;
  }

  async update(userId: string, branchId: string, dto: UpdateBranchDto) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
    });
    if (!branch) throw new NotFoundException('Branche introuvable.');
    await this.access.assertOrgRole(userId, branch.organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const isMain = branch.parentId === null;

    // Déplacement sous une autre branche
    if (dto.parentId !== undefined && dto.parentId !== branch.parentId) {
      if (isMain) {
        throw new BadRequestException(
          "L'église mère ne peut pas être déplacée.",
        );
      }
      const parent = await this.prisma.branch.findUnique({
        where: { id: dto.parentId },
      });
      if (!parent || parent.organizationId !== branch.organizationId) {
        throw new BadRequestException(
          "La branche parente n'appartient pas à cette organisation.",
        );
      }
      if (!parent.isActive && (dto.isActive ?? branch.isActive)) {
        throw new BadRequestException('La branche parente est désactivée.');
      }
      const subtree = await this.access.descendantIds([branchId]);
      if (subtree.includes(dto.parentId)) {
        throw new BadRequestException(
          'Une branche ne peut pas être placée sous elle-même ou sous une de ses sous-branches.',
        );
      }
    }

    // Désactivation / réactivation
    if (dto.isActive === false && branch.isActive) {
      if (isMain) {
        throw new BadRequestException(
          "L'église mère ne peut pas être désactivée.",
        );
      }
      const activeChildren = await this.prisma.branch.count({
        where: { parentId: branchId, isActive: true },
      });
      if (activeChildren > 0) {
        throw new BadRequestException(
          "Désactivez d'abord les sous-branches de cette branche.",
        );
      }
    }
    if (dto.isActive === true && !branch.isActive && branch.parentId) {
      const parent = await this.prisma.branch.findUniqueOrThrow({
        where: { id: dto.parentId ?? branch.parentId },
      });
      if (!parent.isActive) {
        throw new BadRequestException('La branche parente est désactivée.');
      }
    }

    const updated = await this.prisma.branch.update({
      where: { id: branchId },
      data: dto,
      select: branchSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'branch.update',
      entityType: 'branch',
      entityId: branchId,
      data: { ...dto },
    });
    return updated;
  }
}

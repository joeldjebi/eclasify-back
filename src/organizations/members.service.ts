import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { BranchRoleType, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import { UsersService } from '../users/users.service';
import { ServantChurchService } from '../servants/servant-church.service';
import { AddMemberDto } from './dto/add-member.dto';

const MANAGERS: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
];

const memberSelect = {
  id: true,
  role: true,
  createdAt: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
      ...userAvatarSelect,
    },
  },
} as const;

type MemberRow = Prisma.BranchRoleGetPayload<{ select: typeof memberSelect }>;

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly servants: ServantChurchService,
  ) {}

  /** Photo de profil du membre : lien temporaire calculé à la lecture. */
  private async present(row: MemberRow) {
    return { ...row, user: await presentUserAvatar(this.storage, row.user) };
  }

  /** Équipe d'une branche (rôles attribués directement sur cette branche). */
  async list(userId: string, branchId: string) {
    await this.access.assertBranchRole(userId, branchId, MANAGERS);
    const rows = await this.prisma.branchRole.findMany({
      where: { branchId },
      select: memberSelect,
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });
    return Promise.all(rows.map((row) => this.present(row)));
  }

  async add(userId: string, branchId: string, dto: AddMemberDto) {
    const myRoles = await this.access.assertBranchRole(
      userId,
      branchId,
      MANAGERS,
    );
    const branch = await this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
    });
    if (!branch.isActive) {
      throw new BadRequestException('Cette branche est désactivée.');
    }
    if (dto.role === BranchRoleType.ORG_ADMIN) {
      if (branch.parentId !== null) {
        throw new BadRequestException(
          "Le rôle ORG_ADMIN s'attribue uniquement sur l'église mère.",
        );
      }
      if (!myRoles.includes(BranchRoleType.ORG_ADMIN)) {
        throw new ForbiddenException(
          'Seul un administrateur de l’organisation peut nommer un ORG_ADMIN.',
        );
      }
    }

    const member = await this.users.findOrCreateByPhone(
      dto.country,
      dto.phone,
      {
        firstName: dto.firstName,
        lastName: dto.lastName,
      },
    );
    const role = await this.prisma.branchRole.create({
      data: { userId: member.id, branchId, role: dto.role },
      select: memberSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'branch_role.create',
      entityType: 'branch',
      entityId: branchId,
      data: { memberId: member.id, role: dto.role },
    });
    // Un serviteur solo qui prêche désormais dans cette église : son profil solo s'arrête
    await this.servants.enforceFor([member.id]);
    return this.present(role);
  }

  async remove(userId: string, branchId: string, roleId: string) {
    const myRoles = await this.access.assertBranchRole(
      userId,
      branchId,
      MANAGERS,
    );
    const target = await this.prisma.branchRole.findFirst({
      where: { id: roleId, branchId },
      include: { branch: true },
    });
    if (!target) throw new NotFoundException('Membre introuvable.');

    if (
      target.role === BranchRoleType.ORG_ADMIN &&
      !myRoles.includes(BranchRoleType.ORG_ADMIN)
    ) {
      throw new ForbiddenException(
        'Seul un administrateur de l’organisation peut retirer un ORG_ADMIN.',
      );
    }

    // Transaction sérialisable : deux retraits simultanés ne peuvent pas
    // supprimer ensemble les deux derniers administrateurs
    await this.prisma.$transaction(
      async (tx) => {
        if (target.role === BranchRoleType.ORG_ADMIN) {
          const admins = await tx.branchRole.count({
            where: { branchId, role: BranchRoleType.ORG_ADMIN },
          });
          if (admins <= 1) {
            throw new BadRequestException(
              "Impossible de retirer le dernier administrateur de l'organisation.",
            );
          }
        }
        await tx.branchRole.delete({ where: { id: roleId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    await this.audit.log({
      actorId: userId,
      action: 'branch_role.delete',
      entityType: 'branch',
      entityId: branchId,
      data: { memberId: target.userId, role: target.role },
    });
  }
}

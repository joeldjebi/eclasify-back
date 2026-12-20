import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { paginate } from '../../common/dto/pagination-query.dto';
import { searchWords } from '../../common/dto/sort-query';
import {
  IntercessionEndReason,
  IntercessionStatus,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';
import { StorageService } from '../../storage/storage.service';
import { profilePhotoUrl } from '../../users/user-avatar';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AdminIntercessorsQueryDto,
  SetIntercessorStatusDto,
} from './dto/intercession.dto';
import { IntercessorWalletService } from '../offerings/intercessor-wallet.service';
import { IntercessorProfileService } from './intercessor-profile.service';
import { IntercessionNotifier } from './intercession-notifier';

const userSelect = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
} satisfies Prisma.UserSelect;

/** Chemin du selfie du compte (photo de l'intercesseur). */
const avatarPath = {
  avatar: { select: { originalPath: true } },
} satisfies Prisma.UserSelect;

/**
 * Super Admin : validation des intercesseurs, signalements. Jamais le texte des demandes
 * (les engagements ne sont comptés que par statut).
 */
@Injectable()
export class AdminIntercessorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: IntercessionNotifier,
    private readonly profiles: IntercessorProfileService,
    private readonly wallet: IntercessorWalletService,
    private readonly storage: StorageService,
  ) {}

  /** Photo affichée : le selfie du compte (champ `avatar` retiré de la fiche du compte). */
  private async withPhoto<
    T extends { user: { avatar: { originalPath: string } | null } },
  >(r: T) {
    const { avatar, ...user } = r.user;
    return {
      ...r,
      user,
      photoUrl: await profilePhotoUrl(this.storage, { user: { avatar } }),
    };
  }

  async list(query: AdminIntercessorsQueryDto) {
    const words = searchWords(query.q);
    const where: Prisma.IntercessorProfileWhereInput = {
      status: query.status,
      country: query.country
        ? { iso2: query.country.toUpperCase() }
        : undefined,
      AND: words.map((w) => ({
        OR: [
          { displayName: { contains: w, mode: 'insensitive' as const } },
          {
            user: { firstName: { contains: w, mode: 'insensitive' as const } },
          },
          { user: { lastName: { contains: w, mode: 'insensitive' as const } } },
          { user: { phone: { contains: w } } },
        ],
      })),
    };
    const sort = query.sort ?? 'createdAt';
    const order = query.order ?? (sort === 'displayName' ? 'asc' : 'desc');
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.intercessorProfile.findMany({
        where,
        select: {
          id: true,
          displayName: true,
          status: true,
          verificationNote: true,
          verifiedAt: true,
          suspendedAt: true,
          profileUpdatedAt: true,
          createdAt: true,
          user: { select: { ...userSelect, ...avatarPath } },
          country: { select: { iso2: true, name: true } },
          organization: { select: { id: true, name: true } },
          _count: {
            select: {
              reports: true,
              commitments: { where: { status: IntercessionStatus.ACTIVE } },
            },
          },
        },
        orderBy: [{ [sort]: order }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.intercessorProfile.count({ where }),
    ]);
    return {
      items: await Promise.all(
        rows.map(async ({ _count, ...r }) => ({
          ...(await this.withPhoto(r)),
          reportsCount: _count.reports,
          activeCommitments: _count.commitments,
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async findOne(id: string) {
    const p = await this.prisma.intercessorProfile.findUnique({
      where: { id },
      select: {
        id: true,
        displayName: true,
        bio: true,
        status: true,
        verificationNote: true,
        verifiedAt: true,
        suspendedAt: true,
        profileUpdatedAt: true,
        createdAt: true,
        user: { select: { ...userSelect, ...avatarPath } },
        country: {
          select: {
            iso2: true,
            name: true,
            timezone: true,
            currencyCode: true,
            currencySymbol: true,
          },
        },
        organization: { select: { id: true, name: true } },
        kyc: { select: { id: true, status: true, submittedAt: true } },
        reports: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            reason: true,
            createdAt: true,
            reporter: {
              select: { id: true, firstName: true, lastName: true },
            },
          },
        },
      },
    });
    if (!p) throw new NotFoundException('Intercesseur introuvable.');
    const [byStatus, checkIns] = await Promise.all([
      this.prisma.intercessorCommitment.groupBy({
        by: ['status'],
        where: { intercessorId: id },
        _count: { _all: true },
      }),
      this.prisma.intercessorCheckIn.count({
        where: { commitment: { intercessorId: id } },
      }),
    ]);
    const commitments: Record<IntercessionStatus, number> = {
      ACTIVE: 0,
      COMPLETED: 0,
      WITHDRAWN: 0,
    };
    for (const g of byStatus) commitments[g.status] = g._count._all;
    const attendance = await this.profiles.attendanceOf(id, p.country.timezone);
    const { country, ...rest } = p;
    return {
      ...(await this.withPhoto(rest)),
      country: {
        iso2: country.iso2,
        name: country.name,
        timezone: country.timezone,
      },
      // Vérification d'identité (détail : GET /admin/intercessor-kyc/:id) et solde des offrandes
      kycStatus: p.kyc?.status ?? null,
      kycId: p.kyc?.id ?? null,
      wallet: await this.wallet.summaryFor({ id, country }),
      stats: {
        commitments,
        checkIns,
        attendanceRate: attendance.rate,
        attendance,
      },
    };
  }

  /** Valider, refuser, suspendre ou réactiver (motif obligatoire pour refus et suspension). */
  async setStatus(adminId: string, id: string, dto: SetIntercessorStatusDto) {
    const current = await this.prisma.intercessorProfile.findUnique({
      where: { id },
      select: { id: true, userId: true, status: true },
    });
    if (!current) throw new NotFoundException('Intercesseur introuvable.');
    const allowed: Record<VerificationStatus, VerificationStatus[]> = {
      PENDING: [VerificationStatus.VERIFIED, VerificationStatus.REJECTED],
      VERIFIED: [VerificationStatus.SUSPENDED],
      SUSPENDED: [VerificationStatus.VERIFIED],
      REJECTED: [VerificationStatus.VERIFIED],
    };
    if (!allowed[current.status].includes(dto.status)) {
      throw new ConflictException(
        'Ce changement de statut n’est pas possible.',
      );
    }
    const now = new Date();
    const verified = dto.status === VerificationStatus.VERIFIED;
    await this.prisma.$transaction(async (tx) => {
      await tx.intercessorProfile.update({
        where: { id },
        data: {
          status: dto.status,
          verificationNote: dto.note ?? null,
          verifiedAt: verified ? now : undefined,
          suspendedAt: dto.status === VerificationStatus.SUSPENDED ? now : null,
        },
      });
      // Suspendu : ses engagements actifs sont retirés (ils restent visibles comme historique)
      if (dto.status === VerificationStatus.SUSPENDED) {
        await tx.intercessorCommitment.updateMany({
          where: { intercessorId: id, status: IntercessionStatus.ACTIVE },
          data: {
            status: IntercessionStatus.WITHDRAWN,
            endedAt: now,
            endReason: IntercessionEndReason.SUSPENDED,
          },
        });
      }
    });
    await this.audit.log({
      actorId: adminId,
      action: 'intercessor.status',
      entityType: 'intercessor_profile',
      entityId: id,
      data: {
        from: current.status,
        status: dto.status,
        note: dto.note ?? null,
      },
    });
    void this.notifier.profileDecision(current.userId, dto.status);
    return this.findOne(id);
  }
}

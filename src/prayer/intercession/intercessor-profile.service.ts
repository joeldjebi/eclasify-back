import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  IntercessionStatus,
  OrganizationKind,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { profilePhotoSelect, profilePhotoUrl } from '../../users/user-avatar';
import { IntercessorWalletService } from '../offerings/intercessor-wallet.service';
import {
  attendanceRate,
  attendanceSummary,
  AttendanceSummary,
  computeAttendance,
} from './intercession-rules';
import {
  ApplyIntercessorDto,
  ReportIntercessorDto,
  UpdateIntercessorDto,
} from './dto/intercession.dto';

const profileSelect = {
  id: true,
  userId: true,
  displayName: true,
  bio: true,
  ...profilePhotoSelect,
  status: true,
  verificationNote: true,
  verifiedAt: true,
  suspendedAt: true,
  profileUpdatedAt: true,
  createdAt: true,
  organization: { select: { id: true, name: true, slug: true } },
  country: {
    select: {
      id: true,
      iso2: true,
      name: true,
      timezone: true,
      currencyCode: true,
      currencySymbol: true,
    },
  },
  kyc: { select: { status: true, note: true } },
} satisfies Prisma.IntercessorProfileSelect;

export type VerifiedIntercessor = Prisma.IntercessorProfileGetPayload<{
  select: typeof profileSelect;
}>;

/** Côté fidèle : candidature et profil d'intercesseur, signalement d'un intercesseur. */
@Injectable()
export class IntercessorProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly wallet: IntercessorWalletService,
  ) {}

  /** Profil validé de l'utilisateur ; sinon 403 (absent, en attente, refusé ou suspendu). */
  async requireVerified(userId: string): Promise<VerifiedIntercessor> {
    const profile = await this.prisma.intercessorProfile.findUnique({
      where: { userId },
      select: profileSelect,
    });
    if (!profile || profile.status !== VerificationStatus.VERIFIED) {
      throw new ForbiddenException(
        'Votre profil d’intercesseur doit être validé pour accéder à cette page.',
      );
    }
    return profile;
  }

  /** Assiduité globale : créneaux pointés / créneaux dus, sur tous les engagements. */
  async attendanceOf(
    profileId: string,
    timezone: string,
  ): Promise<AttendanceSummary> {
    const rows = await this.prisma.intercessorCommitment.findMany({
      where: { intercessorId: profileId },
      select: {
        startsAt: true,
        endsAt: true,
        endedAt: true,
        times: true,
        checkIns: { select: { localDate: true, time: true } },
      },
    });
    const total = {
      plannedSlots: 0,
      dueSlots: 0,
      prayedSlots: 0,
      missedSlots: 0,
    };
    for (const c of rows) {
      const a = attendanceSummary(computeAttendance(c, c.checkIns, timezone));
      total.plannedSlots += a.plannedSlots;
      total.dueSlots += a.dueSlots;
      total.prayedSlots += a.prayedSlots;
      total.missedSlots += a.missedSlots;
    }
    return {
      ...total,
      rate: attendanceRate(total.prayedSlots, total.dueSlots),
    };
  }

  private async present(p: VerifiedIntercessor) {
    const [active, completed, checkIns, attendance, balance] =
      await Promise.all([
        this.prisma.intercessorCommitment.count({
          where: { intercessorId: p.id, status: IntercessionStatus.ACTIVE },
        }),
        this.prisma.intercessorCommitment.count({
          where: { intercessorId: p.id, status: IntercessionStatus.COMPLETED },
        }),
        this.prisma.intercessorCheckIn.count({
          where: { commitment: { intercessorId: p.id } },
        }),
        this.attendanceOf(p.id, p.country.timezone),
        this.wallet.summaryFor(p),
      ]);
    return {
      id: p.id,
      displayName: p.displayName,
      bio: p.bio,
      photoUrl: await profilePhotoUrl(this.storage, p),
      organization: p.organization,
      country: { iso2: p.country.iso2, name: p.country.name },
      timezone: p.country.timezone,
      status: p.status,
      verificationNote:
        p.status === VerificationStatus.REJECTED ||
        p.status === VerificationStatus.SUSPENDED
          ? p.verificationNote
          : null,
      verifiedAt: p.verifiedAt,
      suspendedAt: p.suspendedAt,
      profileUpdatedAt: p.profileUpdatedAt,
      createdAt: p.createdAt,
      // Vérification d'identité (avant le premier retrait) : null tant que rien n'est soumis
      kycStatus: p.kyc?.status ?? null,
      kycNote:
        p.kyc?.status === VerificationStatus.REJECTED ? p.kyc.note : null,
      // Résumé du solde des offrandes (détail : GET /me/intercessor/wallet)
      wallet: balance,
      stats: {
        activeCommitments: active,
        completedCommitments: completed,
        checkIns,
        attendanceRate: attendance.rate,
        attendance,
      },
    };
  }

  async apply(user: AuthUser, dto: ApplyIntercessorDto) {
    const existing = await this.prisma.intercessorProfile.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Vous avez déjà un profil d’intercesseur.');
    }
    const author = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { countryId: true },
    });
    if (!author.countryId) {
      throw new BadRequestException(
        'Renseignez votre pays dans votre profil pour devenir intercesseur.',
      );
    }
    if (dto.organizationId) await this.assertChurch(dto.organizationId);
    // La photo est le selfie du compte : `dto.photoUrl` (anciennes versions de l'app) est ignoré
    const created = await this.prisma.intercessorProfile.create({
      data: {
        userId: user.id,
        displayName: dto.displayName,
        bio: dto.bio,
        organizationId: dto.organizationId ?? null,
        countryId: author.countryId,
      },
      select: profileSelect,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'intercessor.apply',
      entityType: 'intercessor_profile',
      entityId: created.id,
    });
    return this.present(created);
  }

  private async assertChurch(organizationId: string) {
    const org = await this.prisma.organization.findFirst({
      where: {
        id: organizationId,
        verificationStatus: VerificationStatus.VERIFIED,
        kind: OrganizationKind.CHURCH,
      },
      select: { id: true },
    });
    if (!org) throw new NotFoundException('Église introuvable.');
  }

  async getMine(user: AuthUser) {
    const profile = await this.prisma.intercessorProfile.findUnique({
      where: { userId: user.id },
      select: profileSelect,
    });
    if (!profile) {
      throw new NotFoundException(
        'Vous n’avez pas encore de profil d’intercesseur.',
      );
    }
    return this.present(profile);
  }

  /**
   * Modifier la présentation ou la photo : sans nouvelle validation (le Super Admin voit la
   * date de modification). Un profil REFUSÉ qui se corrige repasse EN ATTENTE.
   */
  async update(user: AuthUser, dto: UpdateIntercessorDto) {
    const current = await this.prisma.intercessorProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, status: true },
    });
    if (!current) {
      throw new NotFoundException(
        'Vous n’avez pas encore de profil d’intercesseur.',
      );
    }
    const data: Prisma.IntercessorProfileUpdateInput = {
      profileUpdatedAt: new Date(),
    };
    if (dto.bio !== undefined) data.bio = dto.bio;
    // Photo : selfie du compte (`dto.photoUrl` des anciennes versions de l'app est ignoré)
    if (current.status === VerificationStatus.REJECTED) {
      data.status = VerificationStatus.PENDING;
      data.verificationNote = null;
    }
    const updated = await this.prisma.intercessorProfile.update({
      where: { id: current.id },
      data,
      select: profileSelect,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'intercessor.update',
      entityType: 'intercessor_profile',
      entityId: current.id,
      data: { bio: dto.bio !== undefined },
    });
    return this.present(updated);
  }

  /** Signaler un intercesseur (un signalement par fidèle et par intercesseur). */
  async report(user: AuthUser, profileId: string, dto: ReportIntercessorDto) {
    const profile = await this.prisma.intercessorProfile.findUnique({
      where: { id: profileId },
      select: { id: true, userId: true },
    });
    if (!profile) throw new NotFoundException('Intercesseur introuvable.');
    if (profile.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous signaler vous-même.',
      );
    }
    try {
      await this.prisma.intercessorReport.create({
        data: {
          intercessorId: profile.id,
          reporterId: user.id,
          reason: dto.reason,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Vous avez déjà signalé cet intercesseur.');
      }
      throw error;
    }
    await this.audit.log({
      actorId: user.id,
      action: 'intercessor.report',
      entityType: 'intercessor_profile',
      entityId: profile.id,
    });
    return { reported: true };
  }
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { canAutoPublish } from '../../common/utils/auto-moderation';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  IntercessionEndReason,
  PrayerStatus,
  Prisma,
  TestimonyStatus,
  VerificationStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { IntercessionNotifier } from '../intercession/intercession-notifier';
import {
  CreatePrayerTestimonyDto,
  ReportPrayerTestimonyDto,
  UpdatePrayerTestimonyDto,
} from './prayer-testimony.dto';
import {
  PT_AUTO_HIDDEN_REASON,
  PT_AUTO_HIDE_REPORTS,
} from './prayer-testimony.rules';

/** Engagements qui voient le témoignage : tous sauf un retrait volontaire. */
export const notVoluntaryWithdrawal: Prisma.IntercessorCommitmentWhereInput = {
  OR: [
    { endReason: null },
    { endReason: { not: IntercessionEndReason.WITHDRAWN } },
  ],
};

const mineSelect = {
  id: true,
  text: true,
  anonymous: true,
  thanksNote: true,
  publicConsent: true,
  status: true,
  rejectionReason: true,
  isHidden: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PrayerTestimonySelect;

type MineRow = Prisma.PrayerTestimonyGetPayload<{ select: typeof mineSelect }>;

/** Vue du fidèle sur son témoignage (statut de publication seulement s'il a consenti). */
export const presentMyTestimony = (t: MineRow | null) =>
  t
    ? {
        id: t.id,
        text: t.text,
        anonymous: t.anonymous,
        thanksNote: t.thanksNote,
        publicConsent: t.publicConsent,
        status: t.publicConsent ? t.status : null,
        rejectionReason:
          t.publicConsent && t.status === TestimonyStatus.REJECTED
            ? t.rejectionReason
            : null,
        hidden: t.publicConsent && t.isHidden,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      }
    : null;

export const myTestimonySelect = mineSelect;

/** Témoignage d'exaucement côté fidèle : écrire, modifier, supprimer ; signalement public. */
@Injectable()
export class PrayerTestimonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: IntercessionNotifier,
  ) {}

  /** Vérifie que la demande est au fidèle et exaucée ; renvoie son témoignage éventuel. */
  private async ownAnswered(userId: string, requestId: string) {
    const r = await this.prisma.prayerRequest.findFirst({
      where: { id: requestId, userId },
      select: {
        id: true,
        status: true,
        user: { select: { firstName: true } },
        country: { select: { testimonyAutoPublish: true } },
        testimony: {
          select: { id: true, status: true, publicConsent: true, text: true },
        },
      },
    });
    if (!r) throw new NotFoundException('Demande de prière introuvable.');
    return r;
  }

  /** Refuse si la demande a déjà un témoignage (contrôle avant de changer le statut). */
  async assertCanCreate(userId: string, requestId: string) {
    const r = await this.ownAnswered(userId, requestId);
    if (r.testimony) {
      throw new ConflictException(
        'Vous avez déjà écrit un témoignage pour cette demande.',
      );
    }
  }

  /**
   * Crée le témoignage : la demande doit être exaucée. Les intercesseurs engagés (hors retrait
   * volontaire) y sont rattachés et prévenus.
   */
  async create(
    user: AuthUser,
    requestId: string,
    dto: CreatePrayerTestimonyDto,
  ) {
    const r = await this.ownAnswered(user.id, requestId);
    if (r.status !== PrayerStatus.ANSWERED) {
      throw new ConflictException(
        'Vous pourrez témoigner une fois votre prière marquée comme exaucée.',
      );
    }
    if (r.testimony) {
      throw new ConflictException(
        'Vous avez déjà écrit un témoignage pour cette demande.',
      );
    }
    const commitments = await this.prisma.intercessorCommitment.findMany({
      where: { requestId, ...notVoluntaryWithdrawal },
      select: {
        id: true,
        intercessorId: true,
        intercessor: { select: { userId: true, status: true } },
      },
    });
    // Public : publié tout de suite si le pays le permet et que le texte passe les filtres
    const autoPublished =
      dto.publicConsent &&
      canAutoPublish(r.country?.testimonyAutoPublish, dto.text);
    let created: MineRow;
    try {
      created = await this.prisma.prayerTestimony.create({
        data: {
          requestId,
          userId: user.id,
          text: dto.text,
          anonymous: dto.anonymous,
          thanksNote: dto.thanksNote?.trim() || null,
          publicConsent: dto.publicConsent,
          ...(autoPublished
            ? { status: TestimonyStatus.APPROVED, moderatedAt: new Date() }
            : {}),
          intercessors: {
            create: [...new Set(commitments.map((c) => c.intercessorId))].map(
              (intercessorId) => ({ intercessorId }),
            ),
          },
        },
        select: mineSelect,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Vous avez déjà écrit un témoignage pour cette demande.',
        );
      }
      throw error;
    }
    await this.audit.log({
      actorId: user.id,
      action: 'prayer_testimony.create',
      entityType: 'prayer_testimony',
      entityId: created.id,
      data: { publicConsent: dto.publicConsent, autoPublished },
    });
    // Un push par intercesseur actif : la route ouvre son propre engagement
    for (const c of commitments) {
      if (c.intercessor.status !== VerificationStatus.VERIFIED) continue;
      void this.notifier.testimonyShared(
        c.intercessor.userId,
        c.id,
        r.user.firstName,
        dto.anonymous,
      );
    }
    return presentMyTestimony(created);
  }

  private async mineOrFail(userId: string, requestId: string) {
    const r = await this.ownAnswered(userId, requestId);
    if (!r.testimony) throw new NotFoundException('Témoignage introuvable.');
    return r.testimony;
  }

  /** Modifier tant qu'il n'est pas approuvé ; un refus corrigé repasse en attente. */
  async update(
    user: AuthUser,
    requestId: string,
    dto: UpdatePrayerTestimonyDto,
  ) {
    const r = await this.ownAnswered(user.id, requestId);
    if (!r.testimony) throw new NotFoundException('Témoignage introuvable.');
    const current = r.testimony;
    if (current.publicConsent && current.status === TestimonyStatus.APPROVED) {
      throw new ConflictException(
        'Ce témoignage est publié : il ne peut plus être modifié. Vous pouvez le supprimer.',
      );
    }
    if (
      dto.text === undefined &&
      dto.anonymous === undefined &&
      dto.thanksNote === undefined &&
      dto.publicConsent === undefined
    ) {
      throw new BadRequestException('Aucune modification à enregistrer.');
    }
    const consent = dto.publicConsent ?? current.publicConsent;
    const data: Prisma.PrayerTestimonyUpdateInput = {
      submittedAt: new Date(),
    };
    if (dto.text !== undefined) data.text = dto.text;
    if (dto.anonymous !== undefined) data.anonymous = dto.anonymous;
    if (dto.thanksNote !== undefined)
      data.thanksNote = dto.thanksNote?.trim() || null;
    if (dto.publicConsent !== undefined) data.publicConsent = dto.publicConsent;
    // Nouveau texte ou nouveau consentement : publié tout de suite s'il passe les filtres,
    // sinon en attente de validation. Un témoignage refusé par le Super Admin lui revient.
    if (consent) {
      const auto =
        !(
          current.publicConsent && current.status === TestimonyStatus.REJECTED
        ) &&
        canAutoPublish(
          r.country?.testimonyAutoPublish,
          dto.text ?? current.text,
        );
      data.status = auto ? TestimonyStatus.APPROVED : TestimonyStatus.PENDING;
      data.rejectionReason = null;
      data.moderatedAt = auto ? new Date() : null;
      data.moderatedBy = { disconnect: true };
    }
    const updated = await this.prisma.prayerTestimony.update({
      where: { id: current.id },
      data,
      select: mineSelect,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer_testimony.update',
      entityType: 'prayer_testimony',
      entityId: current.id,
    });
    return presentMyTestimony(updated);
  }

  /** Supprimer son témoignage (à tout moment, même publié). */
  async remove(user: AuthUser, requestId: string) {
    const current = await this.mineOrFail(user.id, requestId);
    await this.prisma.prayerTestimony.delete({ where: { id: current.id } });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer_testimony.delete',
      entityType: 'prayer_testimony',
      entityId: current.id,
    });
    return { deleted: true };
  }

  /** Signalement public : un par fidèle ; masquage automatique à 3 signalements en attente. */
  async report(user: AuthUser, id: string, dto: ReportPrayerTestimonyDto) {
    const t = await this.prisma.prayerTestimony.findFirst({
      where: {
        id,
        publicConsent: true,
        status: TestimonyStatus.APPROVED,
        isHidden: false,
      },
      select: { id: true, userId: true },
    });
    if (!t) throw new NotFoundException('Témoignage introuvable.');
    if (t.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas signaler votre propre témoignage.',
      );
    }
    const autoHidden = await this.prisma.$transaction(async (tx) => {
      await tx.prayerTestimonyReport.createMany({
        data: [{ userId: user.id, testimonyId: id, reason: dto.reason }],
        skipDuplicates: true,
      });
      const pending = await tx.prayerTestimonyReport.count({
        where: { testimonyId: id, resolvedAt: null },
      });
      if (pending < PT_AUTO_HIDE_REPORTS) return false;
      const { count } = await tx.prayerTestimony.updateMany({
        where: { id, isHidden: false },
        data: {
          isHidden: true,
          hiddenReason: PT_AUTO_HIDDEN_REASON,
          hiddenAt: new Date(),
        },
      });
      return count > 0;
    });
    if (autoHidden) {
      await this.audit.log({
        action: 'prayer_testimony.auto_hide',
        entityType: 'prayer_testimony',
        entityId: id,
      });
    }
    return { reported: true as const };
  }
}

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
  TestimonyFormat,
  TestimonyStatus,
  VerificationStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from '../../testimonies/testimony-media.service';
import { IntercessionNotifier } from '../intercession/intercession-notifier';
import {
  CreatePrayerTestimonyDto,
  isMediaFormat,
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
  city: true,
  publicConsent: true,
  format: true,
  media: { select: testimonyMediaSelect },
  status: true,
  rejectionReason: true,
  isHidden: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PrayerTestimonySelect;

type MineRow = Prisma.PrayerTestimonyGetPayload<{ select: typeof mineSelect }>;

type PresentedMedia = Awaited<
  ReturnType<TestimonyMediaService['presentMedia']>
>;

/**
 * Vue du fidèle sur son témoignage (statut de publication seulement s'il a consenti).
 * [media] : le fichier déjà présenté (URL temporaire), voir PrayerTestimonyService.presentMine.
 */
export const presentMyTestimony = (
  t: MineRow | null,
  media: PresentedMedia = null,
) =>
  t
    ? {
        id: t.id,
        text: t.text,
        format: t.format,
        media,
        anonymous: t.anonymous,
        thanksNote: t.thanksNote,
        city: t.city,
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

const MEDIA_ANONYMOUS =
  'Une note vocale ou une vidéo ne peut pas être anonyme : votre voix ou votre visage sera reconnaissable.';
const MEDIA_MISSING =
  'Envoyez d’abord votre note vocale ou votre vidéo, puis joignez-la à votre témoignage.';
const MEDIA_CONSENT =
  'Pour partager votre voix ou votre visage, cochez la case de consentement.';
const MEDIA_WRONG_FORMAT =
  'Choisissez la note vocale ou la vidéo pour joindre ce fichier.';
const TEXT_MISSING =
  'Écrivez votre témoignage, ou joignez une note vocale ou une vidéo.';

/** Témoignage d'exaucement côté fidèle : écrire, modifier, supprimer ; signalement public. */
@Injectable()
export class PrayerTestimonyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: IntercessionNotifier,
    private readonly media: TestimonyMediaService,
  ) {}

  /** Supprime une note vocale ou une vidéo qui n'est plus jointe à rien (ligne et stockage). */
  discardMedia(mediaId: string | null | undefined) {
    return this.media.discard(mediaId);
  }

  /** Vue du fidèle, avec l'URL temporaire de sa note vocale ou de sa vidéo. */
  async presentMine(t: MineRow | null) {
    return presentMyTestimony(t, await this.media.presentMedia(t?.media));
  }

  /**
   * Contrôles d'un nouveau témoignage avant tout changement d'état : voix ou vidéo jointe,
   * consentement, pas d'anonymat ; texte obligatoire à l'écrit.
   */
  private async checkNew(userId: string, dto: CreatePrayerTestimonyDto) {
    const format = dto.format ?? TestimonyFormat.TEXT;
    if (!isMediaFormat(format)) {
      if (dto.mediaId) throw new BadRequestException(MEDIA_WRONG_FORMAT);
      if (!dto.text) throw new BadRequestException(TEXT_MISSING);
      return;
    }
    if (dto.anonymous) throw new BadRequestException(MEDIA_ANONYMOUS);
    if (!dto.mediaId) throw new BadRequestException(MEDIA_MISSING);
    if (dto.consentMedia !== true) throw new BadRequestException(MEDIA_CONSENT);
    await this.media.assertAttachable(userId, format, dto.mediaId);
  }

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
          select: {
            id: true,
            status: true,
            publicConsent: true,
            text: true,
            city: true,
            format: true,
            mediaId: true,
          },
        },
      },
    });
    if (!r) throw new NotFoundException('Demande de prière introuvable.');
    return r;
  }

  /**
   * Refuse si la demande a déjà un témoignage ou si le témoignage n'est pas complet (contrôle
   * avant de changer le statut).
   */
  async assertCanCreate(
    userId: string,
    requestId: string,
    dto: CreatePrayerTestimonyDto,
  ) {
    const r = await this.ownAnswered(userId, requestId);
    if (r.testimony) {
      throw new ConflictException(
        'Vous avez déjà écrit un témoignage pour cette demande.',
      );
    }
    await this.checkNew(userId, dto);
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
    await this.checkNew(user.id, dto);
    const format = dto.format ?? TestimonyFormat.TEXT;
    const isMedia = isMediaFormat(format);
    const commitments = await this.prisma.intercessorCommitment.findMany({
      where: { requestId, ...notVoluntaryWithdrawal },
      select: {
        id: true,
        intercessorId: true,
        intercessor: { select: { userId: true, status: true } },
      },
    });
    // Public : publié tout de suite (texte, note vocale ou vidéo) si le pays le permet et que
    // le texte éventuel passe les filtres ; sinon en attente de validation du Super Admin
    const autoPublished =
      dto.publicConsent &&
      canAutoPublish(r.country?.testimonyAutoPublish, dto.text ?? '', dto.city);
    let created: MineRow;
    try {
      created = await this.prisma.prayerTestimony.create({
        data: {
          requestId,
          userId: user.id,
          text: dto.text ?? '',
          anonymous: isMedia ? false : dto.anonymous,
          thanksNote: dto.thanksNote?.trim() || null,
          city: dto.city?.trim() || null,
          publicConsent: dto.publicConsent,
          format,
          mediaId: isMedia ? dto.mediaId : null,
          mediaConsentAt: isMedia ? new Date() : null,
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
      data: { publicConsent: dto.publicConsent, autoPublished, format },
    });
    // Un push par intercesseur actif : la route ouvre son propre engagement
    for (const c of commitments) {
      if (c.intercessor.status !== VerificationStatus.VERIFIED) continue;
      void this.notifier.testimonyShared(
        c.intercessor.userId,
        c.id,
        r.user.firstName,
        isMedia ? false : dto.anonymous,
      );
    }
    return this.presentMine(created);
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
      dto.city === undefined &&
      dto.publicConsent === undefined &&
      dto.format === undefined &&
      dto.mediaId === undefined
    ) {
      throw new BadRequestException('Aucune modification à enregistrer.');
    }
    // Format : celui demandé, sinon celui du témoignage ; un nouveau fichier remplace l'ancien
    const format = dto.format ?? current.format;
    const isMedia = isMediaFormat(format);
    const newMediaId =
      isMedia && dto.mediaId && dto.mediaId !== current.mediaId
        ? dto.mediaId
        : undefined;
    if (!isMedia && dto.mediaId) {
      throw new BadRequestException(MEDIA_WRONG_FORMAT);
    }
    if (isMedia) {
      if (dto.anonymous === true) {
        throw new BadRequestException(MEDIA_ANONYMOUS);
      }
      if (!newMediaId && format !== current.format) {
        throw new BadRequestException(MEDIA_MISSING);
      }
      if (newMediaId) {
        if (dto.consentMedia !== true) {
          throw new BadRequestException(MEDIA_CONSENT);
        }
        await this.media.assertAttachable(user.id, format, newMediaId, {
          prayerTestimonyId: current.id,
        });
      }
    } else if (
      current.format !== TestimonyFormat.TEXT &&
      !(dto.text ?? '').trim()
    ) {
      // Retour à l'écrit : un texte est nécessaire
      throw new BadRequestException(TEXT_MISSING);
    }
    const consent = dto.publicConsent ?? current.publicConsent;
    const data: Prisma.PrayerTestimonyUpdateInput = {
      submittedAt: new Date(),
    };
    if (dto.text !== undefined) data.text = dto.text;
    else if (format !== current.format) data.text = '';
    if (isMedia) data.anonymous = false;
    else if (dto.anonymous !== undefined) data.anonymous = dto.anonymous;
    // Fichier retiré (retour à l'écrit) ou remplacé : l'ancien est supprimé après l'enregistrement
    let discardMediaId: string | null = null;
    if (format !== current.format) data.format = format;
    if (newMediaId) {
      data.media = { connect: { id: newMediaId } };
      data.mediaConsentAt = new Date();
      discardMediaId = current.mediaId;
    } else if (!isMedia && current.mediaId) {
      data.media = { disconnect: true };
      data.mediaConsentAt = null;
      discardMediaId = current.mediaId;
    }
    if (dto.thanksNote !== undefined)
      data.thanksNote = dto.thanksNote?.trim() || null;
    if (dto.city !== undefined) data.city = dto.city?.trim() || null;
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
          dto.city !== undefined ? dto.city : current.city,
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
    if (discardMediaId) await this.media.discard(discardMediaId);
    return this.presentMine(updated);
  }

  /** Supprimer son témoignage (à tout moment, même publié). */
  async remove(user: AuthUser, requestId: string) {
    const current = await this.mineOrFail(user.id, requestId);
    await this.prisma.prayerTestimony.delete({ where: { id: current.id } });
    await this.media.discard(current.mediaId);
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

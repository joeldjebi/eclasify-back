import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../common/i18n/language';
import {
  PrayerStatus,
  PrayerVisibility,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePrayerRequestDto, PrayerCursorDto } from './dto/prayer.dto';
import { PrayerAccess } from './prayer-access';
import { PrayerCrypto } from './prayer-crypto';
import { PrayerNotifier } from './prayer-notifier';
import {
  defaultWallText,
  detectDistress,
  PRAYER_DAILY_LIMIT,
  PRAYER_DAILY_WINDOW_MS,
  PRAYER_WALL_TEXT_MAX,
  presentHelpLines,
} from './prayer-rules';

const mineSelect = {
  id: true,
  textEnc: true,
  visibility: true,
  anonymous: true,
  contactMe: true,
  contactChannel: true,
  status: true,
  prayedCount: true,
  lastPrayedAt: true,
  answeredAt: true,
  closedAt: true,
  createdAt: true,
  organization: { select: { id: true, name: true, slug: true } },
  need: {
    select: { slug: true, label: true, labelEn: true },
  },
  wallPost: {
    select: {
      id: true,
      text: true,
      anonymous: true,
      status: true,
      rejectionReason: true,
      isHidden: true,
      prayCount: true,
    },
  },
} satisfies Prisma.PrayerRequestSelect;

type MineRow = Prisma.PrayerRequestGetPayload<{ select: typeof mineSelect }>;

/** Côté fidèle : envoyer une demande de prière, suivre « Mes demandes », la clore ou la supprimer. */
@Injectable()
export class PrayerRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: PrayerCrypto,
    private readonly access: PrayerAccess,
    private readonly notifier: PrayerNotifier,
    private readonly audit: AuditService,
  ) {}

  private present(r: MineRow, lang: AppLanguage) {
    return {
      id: r.id,
      organization: r.organization,
      need: r.need
        ? {
            slug: r.need.slug,
            label: translated(lang, r.need.label, r.need.labelEn),
          }
        : null,
      text: this.crypto.decryptText(r.id, r.textEnc),
      visibility: r.visibility,
      anonymous: r.anonymous,
      contactMe: r.contactMe,
      contactChannel: r.contactChannel,
      status: r.status,
      prayedCount: r.prayedCount,
      lastPrayedAt: r.lastPrayedAt,
      answeredAt: r.answeredAt,
      closedAt: r.closedAt,
      createdAt: r.createdAt,
      wallPost: r.wallPost
        ? {
            id: r.wallPost.id,
            text: r.wallPost.text,
            anonymous: r.wallPost.anonymous,
            status: r.wallPost.status,
            rejectionReason: r.wallPost.rejectionReason,
            hidden: r.wallPost.isHidden,
            prayCount: r.wallPost.prayCount,
          }
        : null,
    };
  }

  /** Églises vérifiées que le fidèle suit : destinataires proposés par défaut. */
  async churches(user: AuthUser) {
    const rows = await this.prisma.follow.findMany({
      where: {
        userId: user.id,
        organization: { verificationStatus: 'VERIFIED' },
      },
      select: {
        organization: { select: { id: true, name: true, slug: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.flatMap((r) => (r.organization ? [r.organization] : [])),
    };
  }

  async create(user: AuthUser, dto: CreatePrayerRequestDto, lang: AppLanguage) {
    if (dto.contactMe && dto.anonymous) {
      throw new BadRequestException(
        'Pour être recontacté(e), la demande ne peut pas être anonyme.',
      );
    }
    if (dto.contactMe && !dto.contactChannel) {
      throw new BadRequestException(
        'Choisissez comment vous recontacter : appel ou WhatsApp.',
      );
    }
    const org = await this.access.verifiedOrganization(dto.organizationId);
    if (!org) throw new NotFoundException('Église introuvable.');

    const author = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: {
        phone: true,
        contactPhone: true,
        country: { select: { iso2: true, helpLines: true } },
      },
    });
    if (dto.contactMe && !author.phone && !author.contactPhone) {
      throw new BadRequestException(
        'Ajoutez un numéro de téléphone à votre profil pour être recontacté(e).',
      );
    }

    let needId: string | null = null;
    if (dto.needSlug && dto.needSlug !== 'other') {
      const need = await this.prisma.lifeNeed.findFirst({
        where: { slug: dto.needSlug, isActive: true },
        select: { id: true },
      });
      if (!need) throw new BadRequestException('Ce sujet n’existe pas.');
      needId = need.id;
    }

    let wallText: string | null = null;
    if (dto.shareOnWall) {
      wallText = dto.wallText?.trim() || defaultWallText(dto.text);
      if (!wallText) {
        throw new BadRequestException(
          `Résumez votre demande en ${PRAYER_WALL_TEXT_MAX} caractères pour la publier sur le mur.`,
        );
      }
    }

    const id = randomUUID();
    const textEnc = this.crypto.encryptText(id, dto.text);
    const since = new Date(Date.now() - PRAYER_DAILY_WINDOW_MS);

    const created = await this.prisma.$transaction(async (tx) => {
      // Verrou par fidèle : deux envois simultanés ne dépassent pas la limite
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'prayer:' + user.id}))`;
      const used = await tx.prayerQuotaEvent.count({
        where: { userId: user.id, createdAt: { gte: since } },
      });
      if (used >= PRAYER_DAILY_LIMIT) {
        throw new HttpException(
          'Vous avez envoyé 3 demandes de prière aujourd’hui. Vous pourrez en envoyer une nouvelle demain.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await tx.prayerQuotaEvent.create({ data: { userId: user.id } });
      const request = await tx.prayerRequest.create({
        data: {
          id,
          userId: user.id,
          organizationId: org.id,
          needId,
          textEnc,
          visibility: dto.visibility,
          anonymous: dto.anonymous,
          contactMe: dto.contactMe,
          contactChannel: dto.contactMe ? dto.contactChannel : null,
        },
        select: { id: true, status: true, createdAt: true },
      });
      const wallPost = wallText
        ? await tx.prayerWallPost.create({
            data: {
              userId: user.id,
              organizationId: org.id,
              requestId: id,
              text: wallText,
              anonymous: dto.wallAnonymous ?? dto.anonymous,
            },
            select: { id: true, status: true },
          })
        : null;
      return { request, wallPost };
    });

    await this.audit.log({
      actorId: user.id,
      action: 'prayer.create',
      entityType: 'prayer_request',
      entityId: id,
      data: { organizationId: org.id, visibility: dto.visibility },
    });
    this.notifier.requestReceived(
      await this.access.readerIds(org.id, dto.visibility),
      { requestId: id, organizationId: org.id, organizationName: org.name },
    );
    if (created.wallPost) {
      this.notifier.wallPending(
        await this.access.readerIds(org.id, PrayerVisibility.PASTOR_ONLY),
        {
          postId: created.wallPost.id,
          organizationId: org.id,
          organizationName: org.name,
        },
      );
    }

    const distress = detectDistress(dto.text);
    const country = author.country ?? org.country;
    return {
      id,
      status: created.request.status,
      createdAt: created.request.createdAt,
      wallPost: created.wallPost,
      distress,
      helpLines: distress ? presentHelpLines(country.helpLines, lang) : [],
    };
  }

  /** Mes demandes, de la plus récente à la plus ancienne. */
  async listMine(user: AuthUser, query: PrayerCursorDto, lang: AppLanguage) {
    const rows = await this.prisma.prayerRequest.findMany({
      where: { userId: user.id },
      select: mineSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((r) => this.present(r, lang)),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  private async mine(user: AuthUser, id: string) {
    const row = await this.prisma.prayerRequest.findFirst({
      where: { id, userId: user.id },
      select: mineSelect,
    });
    if (!row) throw new NotFoundException('Demande de prière introuvable.');
    return row;
  }

  async getMine(user: AuthUser, id: string, lang: AppLanguage) {
    return this.present(await this.mine(user, id), lang);
  }

  /** « Ma prière a été exaucée » : ANSWERED. */
  async markAnswered(user: AuthUser, id: string, lang: AppLanguage) {
    await this.mine(user, id);
    const now = new Date();
    await this.prisma.prayerRequest.update({
      where: { id },
      data: {
        status: PrayerStatus.ANSWERED,
        answeredAt: now,
        lastActivityAt: now,
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.answered',
      entityType: 'prayer_request',
      entityId: id,
    });
    return this.present(await this.mine(user, id), lang);
  }

  /** Le fidèle clôt sa demande : CLOSED. */
  async close(user: AuthUser, id: string, lang: AppLanguage) {
    await this.mine(user, id);
    const now = new Date();
    await this.prisma.prayerRequest.update({
      where: { id },
      data: {
        status: PrayerStatus.CLOSED,
        closedAt: now,
        lastActivityAt: now,
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.closed_by_author',
      entityType: 'prayer_request',
      entityId: id,
    });
    return this.present(await this.mine(user, id), lang);
  }

  /** Vraie suppression, à tout moment (la publication du mur liée est supprimée avec elle). */
  async remove(user: AuthUser, id: string) {
    await this.mine(user, id);
    await this.prisma.$transaction([
      this.prisma.prayerWallPost.deleteMany({ where: { requestId: id } }),
      this.prisma.prayerRequest.delete({ where: { id } }),
    ]);
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.delete',
      entityType: 'prayer_request',
      entityId: id,
    });
    return { deleted: true };
  }
}

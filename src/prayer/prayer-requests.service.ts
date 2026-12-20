import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../common/i18n/language';
import { canAutoPublish } from '../common/utils/auto-moderation';
import {
  IntercessionEndReason,
  IntercessionStatus,
  PrayerStatus,
  PrayerVisibility,
  PrayerWallStatus,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import {
  profilePhotoSelect,
  profilePhotoUrl,
  WithProfilePhoto,
} from '../users/user-avatar';
import { PrismaService } from '../prisma/prisma.service';
import { IntercessionService } from './intercession/intercession.service';
import {
  CreatePrayerRequestDto,
  PrayerCursorDto,
  PrayerLogQueryDto,
  PrayerNotificationsDto,
} from './dto/prayer.dto';
import {
  attendanceSummary,
  computeAttendance,
  nextSlotAt,
  DEFAULT_INTERCESSORS_PER_REQUEST,
} from './intercession/intercession-rules';
import { IntercessionNotifier } from './intercession/intercession-notifier';
import {
  myTestimonySelect,
  presentMyTestimony,
  PrayerTestimonyService,
} from './testimony/prayer-testimony.service';
import { CreatePrayerTestimonyDto } from './testimony/prayer-testimony.dto';
import { OfferingEligibilityService } from './offerings/offering-eligibility.service';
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

/** JJ/MM/AAAA (identique en français et en anglais). */
const formatDate = (d: Date) =>
  `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;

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
  toIntercessors: true,
  notifyOnPrayer: true,
  organization: { select: { id: true, name: true, slug: true } },
  need: {
    select: { slug: true, label: true, labelEn: true },
  },
  country: {
    select: { intercessorsPerRequestMax: true, prayerDeleteCooldownDays: true },
  },
  _count: {
    select: { commitments: { where: { status: IntercessionStatus.ACTIVE } } },
  },
  // Les intercesseurs engagés : tout engagement sauf un retrait volontaire (un intercesseur
  // suspendu reste affiché comme historique, marqué inactif)
  commitments: {
    where: {
      OR: [
        { endReason: null },
        { endReason: { not: IntercessionEndReason.WITHDRAWN } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: {
      mode: true,
      days: true,
      times: true,
      note: true,
      status: true,
      endReason: true,
      startsAt: true,
      endsAt: true,
      endedAt: true,
      createdAt: true,
      checkIns: {
        orderBy: { createdAt: 'asc' },
        select: { localDate: true, time: true, createdAt: true },
      },
      intercessor: {
        select: {
          id: true,
          displayName: true,
          ...profilePhotoSelect,
          status: true,
          organization: { select: { name: true } },
          country: { select: { timezone: true } },
        },
      },
    },
  },
  testimony: { select: myTestimonySelect },
  wallPost: {
    select: {
      id: true,
      text: true,
      anonymous: true,
      status: true,
      rejectionReason: true,
      isHidden: true,
      prayCount: true,
      organization: { select: { id: true, name: true, slug: true } },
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
    private readonly intercession: IntercessionService,
    private readonly intercessionNotifier: IntercessionNotifier,
    private readonly testimonies: PrayerTestimonyService,
    private readonly offers: OfferingEligibilityService,
    private readonly storage: StorageService,
  ) {}

  /**
   * [testimony] : le témoignage déjà présenté (avec l'URL de sa note vocale ou de sa vidéo),
   * voir `presentAll`.
   */
  private async present(
    r: MineRow,
    lang: AppLanguage,
    withDays = true,
    testimony: ReturnType<typeof presentMyTestimony> = presentMyTestimony(
      r.testimony,
    ),
  ) {
    const committed = r._count.commitments;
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
      toIntercessors: r.toIntercessors,
      notifyOnPrayer: r.notifyOnPrayer,
      committedCount: committed,
      maxIntercessors:
        r.country?.intercessorsPerRequestMax ??
        DEFAULT_INTERCESSORS_PER_REQUEST,
      // Intercesseurs qui prient encore : à montrer avant une suppression (avertissement)
      activeCommitments: committed,
      deletePenaltyDays: r.country?.prayerDeleteCooldownDays ?? 7,
      intercessors: await Promise.all(
        r.commitments.map(async (c) => {
          const attendance = computeAttendance(
            c,
            c.checkIns,
            c.intercessor.country.timezone,
          );
          return {
            id: c.intercessor.id,
            displayName: c.intercessor.displayName,
            photoUrl: await profilePhotoUrl(this.storage, c.intercessor),
            organizationName: c.intercessor.organization?.name ?? null,
            timezone: c.intercessor.country.timezone,
            mode: c.mode,
            days: c.days,
            times: c.times,
            note: c.note,
            status: c.status,
            endReason: c.endReason,
            inactive: c.intercessor.status !== VerificationStatus.VERIFIED,
            checkIns: c.checkIns.length,
            lastCheckInAt: c.checkIns[c.checkIns.length - 1]?.createdAt ?? null,
            // Assiduité : le fidèle voit qui a réellement prié (le détail par jour seulement sur la fiche)
            attendance: withDays ? attendance : attendanceSummary(attendance),
            // Prochain créneau à venir (UTC) ; null si terminé, sujet exaucé/clos ou plus rien à venir
            nextSlotAt:
              r.status === PrayerStatus.ANSWERED ||
              r.status === PrayerStatus.CLOSED
                ? null
                : (nextSlotAt(
                    c,
                    c.intercessor.country.timezone,
                  )?.toISOString() ?? null),
            createdAt: c.createdAt,
          };
        }),
      ),
      anonymous: r.anonymous,
      contactMe: r.contactMe,
      contactChannel: r.contactChannel,
      status: r.status,
      prayedCount: r.prayedCount,
      lastPrayedAt: r.lastPrayedAt,
      answeredAt: r.answeredAt,
      closedAt: r.closedAt,
      createdAt: r.createdAt,
      testimony,
      wallPost: r.wallPost
        ? {
            id: r.wallPost.id,
            text: r.wallPost.text,
            anonymous: r.wallPost.anonymous,
            status: r.wallPost.status,
            rejectionReason: r.wallPost.rejectionReason,
            hidden: r.wallPost.isHidden,
            prayCount: r.wallPost.prayCount,
            organization: r.wallPost.organization,
            toIntercessors: r.toIntercessors,
            intercessorsCount: r.toIntercessors ? committed : null,
          }
        : null,
    };
  }

  /** Églises vérifiées que le fidèle suit : destinataires proposés par défaut. */
  async churches(user: AuthUser) {
    const rows = await this.prisma.follow.findMany({
      where: {
        userId: user.id,
        organization: { verificationStatus: 'VERIFIED', kind: 'CHURCH' },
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
    const blockedUntil = await this.blockedUntil(user.id);
    if (blockedUntil) {
      throw new ForbiddenException({
        message: `Vous pourrez envoyer une nouvelle demande le ${formatDate(blockedUntil)}.`,
        code: 'PRAYER_BLOCKED',
        blockedUntil,
      });
    }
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
    const toIntercessors = dto.toIntercessors === true;
    if (!dto.organizationId && !toIntercessors) {
      throw new BadRequestException(
        'Choisissez l’église ou les intercesseurs qui recevront votre demande.',
      );
    }
    if (toIntercessors && dto.intercessorConsent !== true) {
      throw new BadRequestException(
        'Pour envoyer votre demande aux intercesseurs, acceptez qu’ils en lisent le texte complet.',
      );
    }
    if (!dto.organizationId && dto.contactMe) {
      throw new BadRequestException(
        'Le recontact est proposé par les églises : choisissez une église pour être recontacté(e).',
      );
    }
    const org = dto.organizationId
      ? await this.access.verifiedOrganization(dto.organizationId)
      : null;
    if (dto.organizationId && !org) {
      throw new NotFoundException('Église introuvable.');
    }

    const author = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: {
        phone: true,
        contactPhone: true,
        countryId: true,
        country: { select: { iso2: true, helpLines: true } },
      },
    });
    const countryId = author.countryId ?? org?.countryId ?? null;
    if (toIntercessors && !countryId) {
      throw new BadRequestException(
        'Renseignez votre pays dans votre profil pour envoyer votre demande aux intercesseurs.',
      );
    }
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

    // Le fidèle a accepté la publication : le résumé paraît tout de suite sur le mur (avec ou
    // sans église) si le pays le permet et qu'il passe les filtres (lien, e-mail, téléphone,
    // mots interdits). Sinon il attend l'église, ou le Super Admin sans église. L'église (ou le
    // Super Admin) peut toujours le retirer ensuite.
    const wallAutoPublished =
      !!wallText &&
      canAutoPublish(
        countryId
          ? (
              await this.prisma.country.findUnique({
                where: { id: countryId },
                select: { wallAutoPublish: true },
              })
            )?.wallAutoPublish
          : undefined,
        wallText,
      );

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
          organizationId: org?.id ?? null,
          countryId,
          toIntercessors,
          intercessorConsentAt: toIntercessors ? new Date() : null,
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
              // Sans église : modérée par le Super Admin ; avec église : par elle
              organizationId: org?.id ?? null,
              requestId: id,
              text: wallText,
              anonymous: dto.wallAnonymous ?? dto.anonymous,
              ...(wallAutoPublished
                ? {
                    status: PrayerWallStatus.APPROVED,
                    moderatedAt: new Date(),
                  }
                : {}),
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
      data: {
        organizationId: org?.id ?? null,
        toIntercessors,
        visibility: dto.visibility,
        ...(created.wallPost ? { wallAutoPublished } : {}),
      },
    });
    if (org) {
      this.notifier.requestReceived(
        await this.access.readerIds(org.id, dto.visibility),
        { requestId: id, organizationId: org.id, organizationName: org.name },
      );
    }
    if (org && created.wallPost && !wallAutoPublished) {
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
    const country = author.country ?? org?.country ?? null;
    return {
      id,
      status: created.request.status,
      createdAt: created.request.createdAt,
      toIntercessors,
      wallPost: created.wallPost,
      distress,
      helpLines:
        distress && country ? presentHelpLines(country.helpLines, lang) : [],
    };
  }

  /** Fin de la sanction en cours (suppression d'un sujet porté), sinon null. */
  async blockedUntil(userId: string): Promise<Date | null> {
    const row = await this.prisma.prayerRequestPenalty.findFirst({
      where: { userId, until: { gt: new Date() } },
      orderBy: { until: 'desc' },
      select: { until: true },
    });
    return row?.until ?? null;
  }

  /** Le fidèle peut-il envoyer une demande ? `{ blockedUntil, remainingToday }`. */
  async eligibility(user: AuthUser) {
    const since = new Date(Date.now() - PRAYER_DAILY_WINDOW_MS);
    const [blockedUntil, used] = await Promise.all([
      this.blockedUntil(user.id),
      this.prisma.prayerQuotaEvent.count({
        where: { userId: user.id, createdAt: { gte: since } },
      }),
    ]);
    return {
      blockedUntil,
      remainingToday: blockedUntil ? 0 : Math.max(0, PRAYER_DAILY_LIMIT - used),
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
      items: await this.offers.decorate(
        await this.presentAll(page, lang, false),
      ),
      blockedUntil: await this.blockedUntil(user.id),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Vue de la demande avec, pour chaque intercesseur, `canOffer` et `offeredTotal` (offrandes). */
  private async presentWithOffers(r: MineRow, lang: AppLanguage) {
    const [view] = await this.offers.decorate(await this.presentAll([r], lang));
    return view;
  }

  /** Vues des demandes, témoignages compris (URL temporaire de leur voix ou vidéo). */
  private presentAll(rows: MineRow[], lang: AppLanguage, withDays = true) {
    return Promise.all(
      rows.map(async (r) =>
        this.present(
          r,
          lang,
          withDays,
          await this.testimonies.presentMine(r.testimony),
        ),
      ),
    );
  }

  /** Historique des prières : engagements, prières pointées et fins, du plus récent au plus ancien. */
  async prayerLog(user: AuthUser, id: string, query: PrayerLogQueryDto) {
    await this.mine(user, id);
    const before = query.before ? new Date(query.before) : null;
    const lt = before ? { lt: before } : {};
    const person = {
      select: { id: true, displayName: true, ...profilePhotoSelect },
    };
    const take = query.limit + 1;
    const [committed, ended, prayed] = await Promise.all([
      this.prisma.intercessorCommitment.findMany({
        where: { requestId: id, createdAt: lt },
        orderBy: { createdAt: 'desc' },
        take,
        select: { id: true, createdAt: true, intercessor: person },
      }),
      this.prisma.intercessorCommitment.findMany({
        where: {
          requestId: id,
          endedAt: before ? { lt: before } : { not: null },
        },
        orderBy: { endedAt: 'desc' },
        take,
        select: {
          id: true,
          endedAt: true,
          endReason: true,
          intercessor: person,
        },
      }),
      this.prisma.intercessorCheckIn.findMany({
        where: { commitment: { requestId: id }, createdAt: lt },
        orderBy: { createdAt: 'desc' },
        take,
        select: {
          id: true,
          createdAt: true,
          localDate: true,
          time: true,
          commitment: { select: { intercessor: person } },
        },
      }),
    ]);
    type Item = {
      id: string;
      type: 'COMMITTED' | 'PRAYED' | 'ENDED';
      at: Date;
      intercessor: { id: string; displayName: string } & WithProfilePhoto;
      slot: { localDate: string; time: string } | null;
      endReason: string | null;
    };
    const all: Item[] = [
      ...committed.map((c) => ({
        id: `c-${c.id}`,
        type: 'COMMITTED' as const,
        at: c.createdAt,
        intercessor: c.intercessor,
        slot: null,
        endReason: null,
      })),
      ...ended.flatMap((c) =>
        c.endedAt
          ? [
              {
                id: `e-${c.id}`,
                type: 'ENDED' as const,
                at: c.endedAt,
                intercessor: c.intercessor,
                slot: null,
                endReason: c.endReason,
              },
            ]
          : [],
      ),
      ...prayed.map((k) => ({
        id: `p-${k.id}`,
        type: 'PRAYED' as const,
        at: k.createdAt,
        intercessor: k.commitment.intercessor,
        slot: { localDate: k.localDate, time: k.time },
        endReason: null,
      })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));
    const page = all.slice(0, query.limit);
    return {
      items: await Promise.all(
        page.map(async ({ intercessor: { user, ...who }, ...i }) => ({
          ...i,
          intercessor: {
            ...who,
            photoUrl: await profilePhotoUrl(this.storage, { user }),
          },
          at: i.at.toISOString(),
        })),
      ),
      nextBefore:
        all.length > query.limit
          ? page[page.length - 1].at.toISOString()
          : null,
    };
  }

  /** Recevoir (ou non) un push à chaque prière pointée pour cette demande. */
  async setNotifications(
    user: AuthUser,
    id: string,
    dto: PrayerNotificationsDto,
    lang: AppLanguage,
  ) {
    await this.mine(user, id);
    await this.prisma.prayerRequest.update({
      where: { id },
      data: { notifyOnPrayer: dto.notifyOnPrayer },
    });
    return this.presentWithOffers(await this.mine(user, id), lang);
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
    return this.presentWithOffers(await this.mine(user, id), lang);
  }

  /** « Ma prière a été exaucée » : ANSWERED. */
  async markAnswered(
    user: AuthUser,
    id: string,
    lang: AppLanguage,
    testimony?: CreatePrayerTestimonyDto,
  ) {
    await this.mine(user, id);
    const before = await this.prisma.prayerRequest.findUniqueOrThrow({
      where: { id },
      select: { status: true, answeredAt: true, lastActivityAt: true },
    });
    // Un témoignage déjà écrit : refus avant tout changement d'état
    if (testimony) {
      await this.testimonies.assertCanCreate(user.id, id, testimony);
    }
    const now = new Date();
    await this.prisma.prayerRequest.update({
      where: { id },
      data: {
        status: PrayerStatus.ANSWERED,
        answeredAt: now,
        lastActivityAt: now,
      },
    });
    if (testimony) {
      // Tout ou rien : si le témoignage échoue, la demande reprend son état et le fidèle
      // peut réessayer (sinon elle resterait « exaucée » sans le témoignage envoyé)
      try {
        await this.testimonies.create(user, id, testimony);
      } catch (error) {
        await this.prisma.prayerRequest.update({
          where: { id },
          data: {
            status: before.status,
            answeredAt: before.answeredAt,
            lastActivityAt: before.lastActivityAt,
          },
        });
        throw error;
      }
    }
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.answered',
      entityType: 'prayer_request',
      entityId: id,
    });
    await this.intercession.onRequestEnded(id, 'ANSWERED');
    return this.presentWithOffers(await this.mine(user, id), lang);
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
    await this.intercession.onRequestEnded(id, 'CLOSED');
    return this.presentWithOffers(await this.mine(user, id), lang);
  }

  /**
   * Vraie suppression, à tout moment (la publication du mur liée est supprimée avec elle). Si des
   * intercesseurs prient encore pour ce sujet : confirmation exigée (`confirm`), ils sont prévenus,
   * leur historique est conservé, et le fidèle ne peut plus envoyer de demande pendant N jours
   * (réglage du pays ; 0 = désactivé).
   */
  async remove(user: AuthUser, id: string, confirm = false) {
    const own = await this.mine(user, id);
    const meta = await this.prisma.prayerRequest.findUniqueOrThrow({
      where: { id },
      select: {
        country: { select: { prayerDeleteCooldownDays: true } },
        commitments: {
          where: { status: IntercessionStatus.ACTIVE },
          select: { id: true, intercessor: { select: { userId: true } } },
        },
      },
    });
    const days = meta.country?.prayerDeleteCooldownDays ?? 7;
    const active = meta.commitments;
    if (active.length > 0 && !confirm) {
      throw new ConflictException({
        message:
          days > 0
            ? `Des intercesseurs prient pour ce sujet. Si vous le supprimez, ils seront prévenus et vous ne pourrez plus envoyer de demande pendant ${days} jours.`
            : 'Des intercesseurs prient pour ce sujet. Si vous le supprimez, ils seront prévenus.',
        code: 'INTERCESSORS_ACTIVE',
        activeCommitments: active.length,
        penaltyDays: days,
      });
    }
    const now = new Date();
    const until =
      active.length > 0 && days > 0
        ? new Date(now.getTime() + days * 24 * 60 * 60_000)
        : null;
    await this.prisma.$transaction(async (tx) => {
      // L'historique des intercesseurs est conservé (request_id passe à NULL à la suppression)
      if (active.length > 0) {
        await tx.intercessorCommitment.updateMany({
          where: { id: { in: active.map((c) => c.id) } },
          data: {
            status: IntercessionStatus.COMPLETED,
            endedAt: now,
            endReason: IntercessionEndReason.REQUEST_DELETED,
          },
        });
      }
      await tx.prayerWallPost.deleteMany({ where: { requestId: id } });
      // Le fidèle supprime sa demande : son témoignage disparaît aussi (même publié)
      await tx.prayerTestimony.deleteMany({ where: { requestId: id } });
      await tx.prayerRequest.delete({ where: { id } });
      if (until) {
        await tx.prayerRequestPenalty.create({
          data: {
            userId: user.id,
            reason: 'REQUEST_DELETED_WITH_INTERCESSORS',
            until,
          },
        });
      }
    });
    // Note vocale ou vidéo du témoignage supprimé avec la demande
    await this.testimonies.discardMedia(own.testimony?.media?.id);
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.delete',
      entityType: 'prayer_request',
      entityId: id,
      data:
        active.length > 0 ? { activeCommitments: active.length } : undefined,
    });
    if (active.length > 0) {
      void this.intercessionNotifier.requestRemoved(
        active.map((c) => c.intercessor.userId),
      );
    }
    return { deleted: true, blockedUntil: until };
  }
}

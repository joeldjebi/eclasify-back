import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../../common/i18n/language';
import {
  IntercessionEndReason,
  IntercessionStatus,
  PrayerStatus,
  Prisma,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from '../../testimonies/testimony-media.service';
import { PrayerCrypto } from '../prayer-crypto';
import { prayerDisplayName } from '../prayer-rules';
import {
  CheckInDto,
  OpenRequestsQueryDto,
  ScheduleDto,
  UpdateCommitmentDto,
} from './dto/intercession.dto';
import { IntercessionNotifier } from './intercession-notifier';
import {
  commitRefusal,
  computeAttendance,
  computeSchedule,
  isValidTime,
  checkInWindow,
  resolveCheckInSlot,
  zonedToUtc,
  DEFAULT_INTERCESSORS_PER_REQUEST,
  DEFAULT_REQUESTS_PER_INTERCESSOR,
  localParts,
} from './intercession-rules';
import {
  IntercessorProfileService,
  VerifiedIntercessor,
} from './intercessor-profile.service';

/** Statuts d'une demande qui accepte encore des intercesseurs. */
const OPEN_STATUSES: PrayerStatus[] = [
  PrayerStatus.RECEIVED,
  PrayerStatus.PRAYED,
];

const requestSelect = {
  id: true,
  userId: true,
  textEnc: true,
  anonymous: true,
  status: true,
  createdAt: true,
  need: { select: { slug: true, label: true, labelEn: true } },
  user: { select: { firstName: true } },
  testimony: {
    select: {
      text: true,
      anonymous: true,
      thanksNote: true,
      city: true,
      format: true,
      media: { select: testimonyMediaSelect },
      createdAt: true,
    },
  },
  country: { select: { intercessorsPerRequestMax: true } },
  _count: {
    select: {
      commitments: { where: { status: IntercessionStatus.ACTIVE } },
    },
  },
} satisfies Prisma.PrayerRequestSelect;

type RequestRow = Prisma.PrayerRequestGetPayload<{
  select: typeof requestSelect;
}>;

const commitmentSelect = {
  id: true,
  requestId: true,
  mode: true,
  days: true,
  times: true,
  note: true,
  startsAt: true,
  endsAt: true,
  status: true,
  endedAt: true,
  endReason: true,
  createdAt: true,
  checkIns: {
    orderBy: { createdAt: 'asc' },
    select: { localDate: true, time: true, createdAt: true },
  },
  request: { select: requestSelect },
} satisfies Prisma.IntercessorCommitmentSelect;

type CommitmentRow = Prisma.IntercessorCommitmentGetPayload<{
  select: typeof commitmentSelect;
}>;

/** Côté intercesseur validé : sujets ouverts, « Je vais prier », créneaux, pointage. */
@Injectable()
export class IntercessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: PrayerCrypto,
    private readonly profiles: IntercessorProfileService,
    private readonly notifier: IntercessionNotifier,
    private readonly audit: AuditService,
    private readonly media: TestimonyMediaService,
  ) {}

  private presentRequest(
    r: RequestRow,
    lang: AppLanguage,
    fallbackMax: number,
  ) {
    const max = r.country?.intercessorsPerRequestMax ?? fallbackMax;
    const committed = r._count.commitments;
    return {
      id: r.id,
      // Le texte complet : le fidèle a consenti à sa lecture par les intercesseurs
      text: this.crypto.decryptText(r.id, r.textEnc),
      need: r.need
        ? {
            slug: r.need.slug,
            label: translated(lang, r.need.label, r.need.labelEn),
          }
        : null,
      anonymous: r.anonymous,
      // Jamais de téléphone ni de canal de contact ; un fidèle anonyme n'a aucun nom
      displayName: prayerDisplayName(r.user.firstName, r.anonymous, lang),
      status: r.status,
      committedCount: committed,
      maxIntercessors: max,
      full: committed >= max,
      createdAt: r.createdAt,
    };
  }

  /** Engagement présenté, avec l'URL temporaire de la voix ou de la vidéo du témoignage. */
  private async presentCommitment(
    c: CommitmentRow,
    p: VerifiedIntercessor,
    lang: AppLanguage,
  ) {
    const tz = p.country.timezone;
    const now = new Date();
    const today = localParts(now, tz).date;
    const attendance = computeAttendance(c, c.checkIns, tz, now);
    const last = c.checkIns[c.checkIns.length - 1] ?? null;
    return {
      id: c.id,
      mode: c.mode,
      days: c.days,
      times: c.times,
      note: c.note,
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      status: c.status,
      endReason: c.endReason,
      endedAt: c.endedAt,
      checkInsCount: c.checkIns.length,
      lastCheckInAt: last?.createdAt ?? null,
      checkedInToday: c.checkIns.some((k) => k.localDate === today),
      todaySlots: (
        attendance.days.find((d) => d.date === today)?.slots ?? []
      ).map(({ time, state }) => ({
        time,
        state,
        // Pointable maintenant (de 30 min avant à 3 h après l'heure, pas encore pointé)
        open:
          state !== 'PRAYED' &&
          c.status === IntercessionStatus.ACTIVE &&
          checkInWindow(zonedToUtc(today, time, tz), now) === 'OPEN',
      })),
      attendance,
      createdAt: c.createdAt,
      // null : sujet retiré par le fidèle (l'historique de l'intercesseur est conservé)
      request: c.request
        ? {
            ...this.presentRequest(
              c.request,
              lang,
              DEFAULT_INTERCESSORS_PER_REQUEST,
            ),
            // Un sujet exaucé est indiqué
            answered: c.request.status === PrayerStatus.ANSWERED,
            // Témoignage d'exaucement : toujours visible des engagés (sauf retrait volontaire)
            testimony:
              c.request.testimony &&
              c.endReason !== IntercessionEndReason.WITHDRAWN
                ? {
                    text: c.request.testimony.text,
                    format: c.request.testimony.format,
                    media: await this.media.presentMedia(
                      c.request.testimony.media,
                    ),
                    anonymous: c.request.testimony.anonymous,
                    displayName: prayerDisplayName(
                      c.request.user.firstName,
                      c.request.testimony.anonymous,
                      lang,
                    ),
                    thanksNote: c.request.testimony.thanksNote,
                    city: c.request.testimony.city,
                    createdAt: c.request.testimony.createdAt,
                  }
                : null,
          }
        : null,
      requestRemoved: c.request === null,
    };
  }

  /** Sujets ouverts aux intercesseurs : pas les miens, pas ceux où je suis déjà engagé. */
  async listOpen(
    user: AuthUser,
    query: OpenRequestsQueryDto,
    lang: AppLanguage,
  ) {
    const me = await this.profiles.requireVerified(user.id);
    const where: Prisma.PrayerRequestWhereInput = {
      toIntercessors: true,
      status: { in: OPEN_STATUSES },
      userId: { not: user.id },
      commitments: {
        none: { intercessorId: me.id, status: IntercessionStatus.ACTIVE },
      },
      ...(query.need
        ? query.need === 'other'
          ? { needId: null }
          : { need: { slug: query.need } }
        : {}),
    };
    const rows = await this.prisma.prayerRequest.findMany({
      where,
      select: requestSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((r) =>
        this.presentRequest(r, lang, DEFAULT_INTERCESSORS_PER_REQUEST),
      ),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Détail d'un sujet (lecture du texte complet inscrite au journal d'audit). */
  async getRequest(user: AuthUser, id: string, lang: AppLanguage) {
    const me = await this.profiles.requireVerified(user.id);
    const row = await this.prisma.prayerRequest.findFirst({
      where: { id, toIntercessors: true, userId: { not: user.id } },
      select: requestSelect,
    });
    const mine = row
      ? await this.prisma.intercessorCommitment.findUnique({
          where: {
            requestId_intercessorId: { requestId: id, intercessorId: me.id },
          },
          select: commitmentSelect,
        })
      : null;
    if (!row || (!OPEN_STATUSES.includes(row.status) && !mine)) {
      throw new NotFoundException('Demande de prière introuvable.');
    }
    await this.audit.log({
      actorId: user.id,
      action: 'intercession.read',
      entityType: 'prayer_request',
      entityId: id,
    });
    return {
      ...this.presentRequest(row, lang, DEFAULT_INTERCESSORS_PER_REQUEST),
      myCommitment: mine ? await this.presentCommitment(mine, me, lang) : null,
    };
  }

  /** « Je vais prier » : limites appliquées en transaction (verrous, pas de dépassement). */
  async commit(
    user: AuthUser,
    requestId: string,
    dto: ScheduleDto,
    lang: AppLanguage,
  ) {
    const me = await this.profiles.requireVerified(user.id);
    const schedule = computeSchedule(dto, me.country.timezone, new Date());
    const note = dto.note?.trim() || null;

    const result = await this.prisma.$transaction(async (tx) => {
      // Verrou par intercesseur, puis par demande : ordre constant, aucun blocage croisé
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'intercessor:' + me.id}))`;
      await tx.$queryRaw`SELECT id FROM prayer_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
      const request = await tx.prayerRequest.findUnique({
        where: { id: requestId },
        select: {
          id: true,
          userId: true,
          status: true,
          toIntercessors: true,
          prayedCount: true,
          country: {
            select: { intercessorsPerRequestMax: true },
          },
        },
      });
      if (!request || !request.toIntercessors) {
        throw new NotFoundException('Demande de prière introuvable.');
      }
      if (request.userId === user.id) {
        throw new ForbiddenException(
          'Vous ne pouvez pas vous engager sur votre propre demande.',
        );
      }
      if (!OPEN_STATUSES.includes(request.status)) {
        throw new ConflictException(
          'Cette demande n’accepte plus de nouveaux intercesseurs.',
        );
      }
      const existing = await tx.intercessorCommitment.findUnique({
        where: {
          requestId_intercessorId: { requestId, intercessorId: me.id },
        },
        select: { id: true, status: true, endReason: true },
      });
      if (existing?.status === IntercessionStatus.ACTIVE) {
        throw new ConflictException('Vous priez déjà pour ce sujet.');
      }
      const [activeOnRequest, activeForIntercessor, mineCountry] =
        await Promise.all([
          tx.intercessorCommitment.count({
            where: { requestId, status: IntercessionStatus.ACTIVE },
          }),
          tx.intercessorCommitment.count({
            where: {
              intercessorId: me.id,
              status: IntercessionStatus.ACTIVE,
            },
          }),
          tx.country.findUniqueOrThrow({
            where: { id: me.country.id },
            select: { requestsPerIntercessorMax: true },
          }),
        ]);
      const refusal = commitRefusal({
        activeOnRequest,
        perRequestMax:
          request.country?.intercessorsPerRequestMax ??
          DEFAULT_INTERCESSORS_PER_REQUEST,
        activeForIntercessor,
        perIntercessorMax:
          mineCountry.requestsPerIntercessorMax ??
          DEFAULT_REQUESTS_PER_INTERCESSOR,
      });
      if (refusal === 'REQUEST_FULL') {
        throw new ConflictException(
          'Ce sujet a déjà atteint son nombre maximum d’intercesseurs.',
        );
      }
      if (refusal === 'INTERCESSOR_FULL') {
        throw new ConflictException(
          'Vous portez déjà le nombre maximum de sujets en même temps. Terminez-en un avant d’en prendre un autre.',
        );
      }
      const data = {
        mode: schedule.mode,
        days: schedule.days,
        times: schedule.times,
        note,
        startsAt: schedule.startsAt,
        endsAt: schedule.endsAt,
        status: IntercessionStatus.ACTIVE,
        endedAt: null,
        endReason: null,
      };
      const commitment = existing
        ? await tx.intercessorCommitment.update({
            where: { id: existing.id },
            data,
            select: commitmentSelect,
          })
        : await tx.intercessorCommitment.create({
            data: { ...data, requestId, intercessorId: me.id },
            select: commitmentSelect,
          });
      // prayedCount = nombre total d'intercesseurs engagés, plafonné par la limite du pays.
      // +1 à chaque nouvel engagement (ou retour après retrait volontaire, qui avait décompté) ;
      // premier engagement : RECEIVED → PRAYED.
      const now = new Date();
      const counts = !existing || existing.endReason === 'WITHDRAWN';
      const max =
        request.country?.intercessorsPerRequestMax ??
        DEFAULT_INTERCESSORS_PER_REQUEST;
      await tx.prayerRequest.update({
        where: { id: requestId },
        data: {
          lastActivityAt: now,
          lastPrayedAt: now,
          ...(request.status === PrayerStatus.RECEIVED
            ? { status: PrayerStatus.PRAYED }
            : {}),
          ...(counts
            ? { prayedCount: Math.min(request.prayedCount + 1, max) }
            : {}),
        },
      });
      return { commitment, authorId: request.userId };
    });

    await this.audit.log({
      actorId: user.id,
      action: 'intercession.commit',
      entityType: 'prayer_request',
      entityId: requestId,
      data: { commitmentId: result.commitment.id, mode: schedule.mode },
    });
    void this.notifier.committed(result.authorId, me.displayName, requestId);
    return this.presentCommitment(result.commitment, me, lang);
  }

  private async ownCommitment(profileId: string, id: string) {
    const c = await this.prisma.intercessorCommitment.findFirst({
      where: { id, intercessorId: profileId },
      select: { ...commitmentSelect },
    });
    if (!c) throw new NotFoundException('Engagement introuvable.');
    return c;
  }

  /** Modifier les créneaux ou le mot d'encouragement d'un engagement actif. */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateCommitmentDto,
    lang: AppLanguage,
  ) {
    const me = await this.profiles.requireVerified(user.id);
    const current = await this.ownCommitment(me.id, id);
    if (current.status !== IntercessionStatus.ACTIVE) {
      throw new ConflictException('Cet engagement est terminé.');
    }
    const data: Prisma.IntercessorCommitmentUpdateInput = {};
    if (dto.note !== undefined) data.note = dto.note?.trim() || null;
    if (
      dto.mode !== undefined ||
      dto.days !== undefined ||
      dto.times !== undefined
    ) {
      const schedule = computeSchedule(
        {
          mode: dto.mode ?? current.mode,
          days: dto.days ?? current.days,
          times: dto.times ?? current.times,
        },
        me.country.timezone,
        new Date(),
      );
      data.mode = schedule.mode;
      data.days = schedule.days;
      data.times = schedule.times;
      data.startsAt = schedule.startsAt;
      data.endsAt = schedule.endsAt;
    }
    const updated = await this.prisma.intercessorCommitment.update({
      where: { id },
      data,
      select: commitmentSelect,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'intercession.update',
      entityType: 'intercessor_commitment',
      entityId: id,
    });
    return this.presentCommitment(updated, me, lang);
  }

  /** Se retirer d'un sujet (WITHDRAWN) : le compteur de la demande diminue de 1. */
  async withdraw(user: AuthUser, id: string) {
    const me = await this.profiles.requireVerified(user.id);
    const current = await this.ownCommitment(me.id, id);
    if (current.status === IntercessionStatus.ACTIVE) {
      await this.prisma.$transaction(async (tx) => {
        await tx.intercessorCommitment.update({
          where: { id },
          data: {
            status: IntercessionStatus.WITHDRAWN,
            endedAt: new Date(),
            endReason: IntercessionEndReason.WITHDRAWN,
          },
        });
        if (current.requestId) {
          await tx.prayerRequest.updateMany({
            where: { id: current.requestId, prayedCount: { gt: 0 } },
            data: { prayedCount: { decrement: 1 } },
          });
        }
      });
      await this.audit.log({
        actorId: user.id,
        action: 'intercession.withdraw',
        entityType: 'intercessor_commitment',
        entityId: id,
      });
    }
    return { withdrawn: true };
  }

  /**
   * « J'ai prié » pour un créneau (un pointage par créneau et par jour local). Sans `time` : le
   * créneau du jour le plus récent déjà commencé, sinon le premier du jour.
   */
  async checkIn(
    user: AuthUser,
    id: string,
    dto: CheckInDto,
    lang: AppLanguage,
  ) {
    const me = await this.profiles.requireVerified(user.id);
    const current = await this.ownCommitment(me.id, id);
    if (current.status !== IntercessionStatus.ACTIVE) {
      throw new BadRequestException('Cet engagement est terminé.');
    }
    const tz = me.country.timezone;
    const now = new Date();
    if (dto.time !== undefined && !isValidTime(dto.time)) {
      throw new BadRequestException(
        'Cette heure ne fait pas partie des créneaux de cet engagement.',
      );
    }
    // Pointage honnête : seulement pendant la fenêtre du créneau (30 min avant à 3 h après)
    const slot = resolveCheckInSlot(current, tz, now, dto.time);
    if (slot === 'NOT_A_SLOT') {
      throw new BadRequestException(
        'Cette heure ne fait pas partie des créneaux de cet engagement.',
      );
    }
    if (slot === 'EARLY') {
      throw new BadRequestException(
        'Ce créneau n’est pas encore ouvert : vous pourrez le pointer 30 minutes avant son heure.',
      );
    }
    if (slot === 'CLOSED') {
      throw new BadRequestException(
        'Aucun créneau ouvert pour le moment : un créneau se pointe de 30 minutes avant à 3 heures après son heure.',
      );
    }
    const { localDate, time } = slot;
    try {
      await this.prisma.intercessorCheckIn.create({
        data: { commitmentId: id, localDate, time },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Ce créneau est déjà pointé.');
      }
      throw error;
    }
    // Le rappel de ce créneau n'est plus utile s'il n'est pas encore parti
    await this.prisma.intercessorReminder
      .create({ data: { commitmentId: id, localDate, time } })
      .catch(() => undefined);
    if (current.requestId) {
      const request = await this.prisma.prayerRequest.update({
        where: { id: current.requestId },
        data: { lastPrayedAt: now, lastActivityAt: now },
        select: { userId: true, status: true, notifyOnPrayer: true },
      });
      // Le fidèle est prévenu de chaque prière tant que le sujet est ouvert et qu'il le souhaite
      if (request.notifyOnPrayer && OPEN_STATUSES.includes(request.status)) {
        void this.notifier.prayed(
          request.userId,
          me.displayName,
          current.requestId,
        );
      }
    }
    return this.presentCommitment(
      await this.ownCommitment(me.id, id),
      me,
      lang,
    );
  }

  /** Mes sujets portés : actifs d'abord, puis terminés (les plus récents). */
  async listMine(user: AuthUser, lang: AppLanguage) {
    const me = await this.profiles.requireVerified(user.id);
    const [active, ended] = await Promise.all([
      this.prisma.intercessorCommitment.findMany({
        where: { intercessorId: me.id, status: IntercessionStatus.ACTIVE },
        select: commitmentSelect,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.intercessorCommitment.findMany({
        where: {
          intercessorId: me.id,
          status: { not: IntercessionStatus.ACTIVE },
        },
        select: commitmentSelect,
        orderBy: [{ endedAt: 'desc' }, { createdAt: 'desc' }],
        take: 100,
      }),
    ]);
    return {
      items: await Promise.all(
        [...active, ...ended].map((c) => this.presentCommitment(c, me, lang)),
      ),
    };
  }

  /**
   * La demande est exaucée ou close : ses engagements actifs passent COMPLETED et les
   * intercesseurs sont prévenus.
   */
  async onRequestEnded(requestId: string, outcome: 'ANSWERED' | 'CLOSED') {
    const active = await this.prisma.intercessorCommitment.findMany({
      where: { requestId, status: IntercessionStatus.ACTIVE },
      select: { id: true, intercessor: { select: { userId: true } } },
    });
    if (active.length === 0) return;
    await this.prisma.intercessorCommitment.updateMany({
      where: { id: { in: active.map((c) => c.id) } },
      data: {
        status: IntercessionStatus.COMPLETED,
        endedAt: new Date(),
        endReason: IntercessionEndReason[outcome],
      },
    });
    void this.notifier.requestEnded(
      active.map((c) => c.intercessor.userId),
      outcome,
    );
  }
}

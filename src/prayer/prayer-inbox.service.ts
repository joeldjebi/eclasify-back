import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../common/i18n/language';
import {
  BranchRoleType,
  PrayerStatus,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  PrayerAssignDto,
  PrayerListQueryDto,
  PrayerNoteDto,
  PrayerReportDto,
} from './dto/prayer.dto';
import {
  PRAYER_ADMIN_ROLES,
  PrayerAccess,
  PrayerAccessLevel,
} from './prayer-access';
import { IntercessionService } from './intercession/intercession.service';
import { PrayerCrypto } from './prayer-crypto';
import { PrayerNotifier } from './prayer-notifier';
import { prayerDisplayName } from './prayer-rules';

const PREVIEW_LENGTH = 80;
const WEEK_MS = 7 * 24 * 60 * 60_000;

const inboxSelect = {
  id: true,
  organizationId: true,
  textEnc: true,
  visibility: true,
  anonymous: true,
  contactMe: true,
  contactChannel: true,
  status: true,
  prayedCount: true,
  lastPrayedAt: true,
  firstViewedAt: true,
  abuseReportedAt: true,
  createdAt: true,
  noteEnc: true,
  need: { select: { slug: true, label: true, labelEn: true } },
  user: { select: { firstName: true, phone: true, contactPhone: true } },
  assignedTo: { select: { id: true, firstName: true, lastName: true } },
  wallPost: { select: { id: true, status: true } },
} satisfies Prisma.PrayerRequestSelect;

type InboxRow = Prisma.PrayerRequestGetPayload<{ select: typeof inboxSelect }>;

const personName = (u: { firstName: string | null; lastName: string | null }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || '—';

/** Boîte « Prières » de l'église : lecture contrôlée par rôle et journalisée. */
@Injectable()
export class PrayerInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PrayerAccess,
    private readonly crypto: PrayerCrypto,
    private readonly notifier: PrayerNotifier,
    private readonly audit: AuditService,
    private readonly intercession: IntercessionService,
  ) {}

  /** Informations communes (jamais de nom ni de numéro si anonyme, ni sans contactMe). */
  private base(r: InboxRow, lang: AppLanguage) {
    const showPerson = !r.anonymous;
    return {
      id: r.id,
      status: r.status,
      visibility: r.visibility,
      need: r.need
        ? {
            slug: r.need.slug,
            label: translated(lang, r.need.label, r.need.labelEn),
          }
        : null,
      isNew: r.firstViewedAt === null && r.status === PrayerStatus.RECEIVED,
      displayName: showPerson
        ? prayerDisplayName(r.user.firstName, false, lang)
        : prayerDisplayName(null, true, lang),
      contactMe: r.contactMe,
      contactChannel: r.contactMe ? r.contactChannel : null,
      prayedCount: r.prayedCount,
      lastPrayedAt: r.lastPrayedAt,
      reported: r.abuseReportedAt !== null,
      assignedTo: r.assignedTo
        ? { id: r.assignedTo.id, name: personName(r.assignedTo) }
        : null,
      wallPost: r.wallPost,
      createdAt: r.createdAt,
    };
  }

  private async load(user: AuthUser, id: string) {
    const row = await this.prisma.prayerRequest.findUnique({
      where: { id },
      select: inboxSelect,
    });
    // Une demande envoyée aux intercesseurs seulement n'appartient à aucune église
    if (!row || !row.organizationId) {
      throw new NotFoundException('Demande de prière introuvable.');
    }
    const orgId = row.organizationId;
    const level = await this.access.assertAccess(user, orgId);
    if (!this.access.canRead(level, row.visibility)) {
      throw new ForbiddenException(
        'Cette demande est réservée au pasteur et aux administrateurs.',
      );
    }
    return { row: { ...row, organizationId: orgId }, level };
  }

  private readable(level: PrayerAccessLevel, organizationId: string) {
    return {
      organizationId,
      visibility: {
        in: this.access.visibilities(
          level as Exclude<PrayerAccessLevel, 'NONE'>,
        ),
      },
    } satisfies Prisma.PrayerRequestWhereInput;
  }

  /**
   * Liste : demandes lisibles par l'utilisateur seulement. Chaque aperçu de texte est inscrit
   * au journal d'audit (action prayer.preview).
   */
  async list(
    user: AuthUser,
    organizationId: string,
    query: PrayerListQueryDto,
    lang: AppLanguage,
  ) {
    const level = await this.access.assertAccess(user, organizationId);
    const base = this.readable(level, organizationId);
    const where: Prisma.PrayerRequestWhereInput = {
      ...base,
      ...(query.status ? { status: query.status } : {}),
      ...(query.need === 'other'
        ? { needId: null }
        : query.need
          ? { need: { slug: query.need } }
          : {}),
    };
    const [rows, grouped, newCount] = await Promise.all([
      this.prisma.prayerRequest.findMany({
        where,
        select: inboxSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      this.prisma.prayerRequest.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
      }),
      this.newCount(base),
    ]);
    const page = rows.slice(0, query.limit);
    if (page.length > 0) {
      await this.prisma.auditLog.createMany({
        data: page.map((r) => ({
          actorId: user.id,
          action: 'prayer.preview',
          entityType: 'prayer_request',
          entityId: r.id,
        })),
      });
    }
    const counts = { RECEIVED: 0, PRAYED: 0, ANSWERED: 0, CLOSED: 0 };
    for (const g of grouped) counts[g.status] = g._count._all;
    return {
      items: page.map((r) => {
        const text = this.crypto.decryptText(r.id, r.textEnc);
        return {
          ...this.base(r, lang),
          preview:
            text.length > PREVIEW_LENGTH
              ? `${text.slice(0, PREVIEW_LENGTH).trimEnd()}…`
              : text,
        };
      }),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
      counts,
      newCount,
    };
  }

  private newCount(base: Prisma.PrayerRequestWhereInput) {
    return this.prisma.prayerRequest.count({
      where: { ...base, status: PrayerStatus.RECEIVED, firstViewedAt: null },
    });
  }

  /** Compteur du menu et ligne du tableau de bord : nouvelles, cette semaine, portées en prière. */
  async summary(user: AuthUser, organizationId: string) {
    const level = await this.access.assertAccess(user, organizationId);
    const base = this.readable(level, organizationId);
    const since = new Date(Date.now() - WEEK_MS);
    const [newCount, week, prayed] = await Promise.all([
      this.newCount(base),
      this.prisma.prayerRequest.count({
        where: { ...base, createdAt: { gte: since } },
      }),
      this.prisma.prayerRequest.count({
        where: { ...base, createdAt: { gte: since }, prayedCount: { gt: 0 } },
      }),
    ]);
    return { new: newCount, weekReceived: week, weekPrayed: prayed };
  }

  /** Détail : texte, prénom, numéro seulement si contactMe, note. Lecture inscrite au journal. */
  async get(user: AuthUser, id: string, lang: AppLanguage) {
    const { row } = await this.load(user, id);
    if (row.firstViewedAt === null) {
      await this.prisma.prayerRequest.update({
        where: { id },
        data: { firstViewedAt: new Date() },
      });
    }
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.read',
      entityType: 'prayer_request',
      entityId: id,
      data: { organizationId: row.organizationId },
    });
    return this.detail(row, lang, row.firstViewedAt === null);
  }

  private detail(row: InboxRow, lang: AppLanguage, wasNew = false) {
    return {
      ...this.base(row, lang),
      isNew: wasNew && row.status === PrayerStatus.RECEIVED,
      text: this.crypto.decryptText(row.id, row.textEnc),
      // Numéro communiqué seulement si le fidèle l'a autorisé (jamais en mode anonyme)
      phone:
        row.contactMe && !row.anonymous
          ? (row.user.phone ?? row.user.contactPhone)
          : null,
      note: row.noteEnc ? this.crypto.decryptNote(row.id, row.noteEnc) : null,
    };
  }

  private async touch(id: string, data: Prisma.PrayerRequestUpdateInput) {
    await this.prisma.prayerRequest.update({
      where: { id },
      data: { ...data, lastActivityAt: new Date() },
    });
    return this.prisma.prayerRequest.findUniqueOrThrow({
      where: { id },
      select: inboxSelect,
    });
  }

  /** « Nous avons prié » : utilisable plusieurs fois ; notifie le fidèle. */
  async prayed(user: AuthUser, id: string, lang: AppLanguage) {
    const { row } = await this.load(user, id);
    if (
      row.status === PrayerStatus.CLOSED ||
      row.status === PrayerStatus.ANSWERED
    ) {
      throw new BadRequestException('Cette demande est déjà terminée.');
    }
    const now = new Date();
    const updated = await this.touch(id, {
      status: PrayerStatus.PRAYED,
      prayedCount: { increment: 1 },
      lastPrayedAt: now,
      ...(row.firstViewedAt ? {} : { firstViewedAt: now }),
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.prayed',
      entityType: 'prayer_request',
      entityId: id,
    });
    const [org, owner] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: row.organizationId },
        select: { id: true, name: true },
      }),
      this.prisma.prayerRequest.findUniqueOrThrow({
        where: { id },
        select: { userId: true },
      }),
    ]);
    this.notifier.requestPrayed(owner.userId, {
      requestId: id,
      organizationId: org.id,
      organizationName: org.name,
    });
    return this.detail(updated, lang);
  }

  async setNote(
    user: AuthUser,
    id: string,
    dto: PrayerNoteDto,
    lang: AppLanguage,
  ) {
    await this.load(user, id);
    const note = dto.note?.trim() || null;
    const updated = await this.touch(id, {
      noteEnc: note ? this.crypto.encryptNote(id, note) : null,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.note',
      entityType: 'prayer_request',
      entityId: id,
    });
    return this.detail(updated, lang);
  }

  /** Équipe de prière et administrateurs à qui confier une demande. */
  async team(user: AuthUser, organizationId: string) {
    const level = await this.access.assertAccess(user, organizationId);
    if (level !== 'ADMIN') {
      throw new ForbiddenException(
        'Seuls le pasteur et les administrateurs peuvent confier une demande.',
      );
    }
    const rows = await this.prisma.branchRole.findMany({
      where: {
        branch: { organizationId },
        role: { in: [...PRAYER_ADMIN_ROLES, BranchRoleType.PRAYER_TEAM] },
        user: { isSuperAdmin: false },
      },
      select: {
        role: true,
        user: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    const byUser = new Map<
      string,
      { id: string; name: string; roles: string[] }
    >();
    for (const r of rows) {
      const entry = byUser.get(r.user.id) ?? {
        id: r.user.id,
        name: personName(r.user),
        roles: [],
      };
      entry.roles.push(r.role);
      byUser.set(r.user.id, entry);
    }
    return { items: [...byUser.values()] };
  }

  /** « Confier à… » : le membre doit pouvoir lire cette demande. */
  async assign(
    user: AuthUser,
    id: string,
    dto: PrayerAssignDto,
    lang: AppLanguage,
  ) {
    const { row, level } = await this.load(user, id);
    if (level !== 'ADMIN') {
      throw new ForbiddenException(
        'Seuls le pasteur et les administrateurs peuvent confier une demande.',
      );
    }
    if (dto.userId) {
      const readers = await this.access.readerIds(
        row.organizationId,
        row.visibility,
      );
      if (!readers.includes(dto.userId)) {
        throw new BadRequestException(
          'Ce membre ne peut pas lire cette demande. Choisissez quelqu’un de l’équipe autorisée.',
        );
      }
    }
    const updated = await this.touch(id, {
      assignedTo: dto.userId
        ? { connect: { id: dto.userId } }
        : { disconnect: true },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.assign',
      entityType: 'prayer_request',
      entityId: id,
      data: { assignedToId: dto.userId },
    });
    return this.detail(updated, lang);
  }

  /** Signaler une demande abusive (compte dans les statistiques du Super Admin). */
  async report(
    user: AuthUser,
    id: string,
    dto: PrayerReportDto,
    lang: AppLanguage,
  ) {
    await this.load(user, id);
    const updated = await this.touch(id, {
      abuseReportedAt: new Date(),
      abuseReportedById: user.id,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.report',
      entityType: 'prayer_request',
      entityId: id,
      data: dto.reason ? { reason: dto.reason } : undefined,
    });
    return this.detail(updated, lang);
  }

  async close(user: AuthUser, id: string, lang: AppLanguage) {
    await this.load(user, id);
    const updated = await this.touch(id, {
      status: PrayerStatus.CLOSED,
      closedAt: new Date(),
    });
    await this.audit.log({
      actorId: user.id,
      action: 'prayer.close',
      entityType: 'prayer_request',
      entityId: id,
    });
    await this.intercession.onRequestEnded(id, 'CLOSED');
    return this.detail(updated, lang);
  }
}

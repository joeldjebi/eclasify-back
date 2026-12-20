import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  BranchRoleType,
  LivePlatform,
  LiveReviewStatus,
  LiveStatus,
  OrganizationKind,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  CreateLiveDto,
  ManageLivesQueryDto,
  ModerateLiveDto,
  PendingLivesQueryDto,
  PublicLivesQueryDto,
  ReviewLiveDto,
  UpdateLiveDto,
} from './dto/lives.dto';
import {
  embedUrlFor,
  parseLiveLink,
  ParsedLiveLink,
  PLATFORM_LABELS,
  UNRECOGNIZED_LINK_MESSAGE,
} from './live-links';
import {
  isPubliclyVisible,
  LIVE_MAX_DURATION_MS,
  LiveRow,
  liveSelect,
  presentLive,
  presentManagedLive,
  visibleLive,
} from './live-presenter';
import { REALTIME_EVENTS, RealtimeGateway } from './realtime.gateway';

const MANAGERS: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
];
const UPCOMING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Une date prévue peut être légèrement dans le passé (saisie « à l'heure pile »). */
const SCHEDULE_TOLERANCE_MS = 10 * 60 * 1000;
/** Rafraîchissement des statuts au moment de la lecture : au plus une fois par 15 s. */
const READ_REFRESH_MS = 15_000;

const statusOrder: Record<LiveStatus, number> = {
  LIVE: 0,
  SCHEDULED: 1,
  ENDED: 2,
};

/** LIVE d'abord (le plus récent), puis les programmés (le plus proche), puis les terminés. */
function sortLives(rows: LiveRow[]): LiveRow[] {
  return [...rows].sort((a, b) => {
    const s = statusOrder[a.status] - statusOrder[b.status];
    if (s !== 0) return s;
    if (a.status === LiveStatus.LIVE)
      return (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0);
    if (a.status === LiveStatus.SCHEDULED)
      return (
        (a.scheduledAt?.getTime() ?? Infinity) -
        (b.scheduledAt?.getTime() ?? Infinity)
      );
    return (b.endedAt?.getTime() ?? 0) - (a.endedAt?.getTime() ?? 0);
  });
}

type Transition = {
  status: LiveStatus;
  startedAt?: Date | null;
  endedAt?: Date | null;
  scheduledAt?: Date | null;
};

@Injectable()
export class LivesService {
  private readonly logger = new Logger(LivesService.name);
  private lastRefresh = 0;
  private refreshing?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly realtime: RealtimeGateway,
  ) {}

  // ── Liens ───────────────────────────────────

  /** Reconnaît la plateforme d'un lien (aperçu du formulaire du back-office). */
  detect(url: string, expected?: LivePlatform) {
    const parsed = this.parseOrFail(url, expected);
    return { ...parsed, embedUrl: embedUrlFor(parsed) };
  }

  private parseOrFail(url: string, expected?: LivePlatform): ParsedLiveLink {
    const parsed = parseLiveLink(url);
    if (!parsed) throw new BadRequestException(UNRECOGNIZED_LINK_MESSAGE);
    if (expected && parsed.platform !== expected) {
      throw new BadRequestException(
        `Ce lien est un lien ${PLATFORM_LABELS[parsed.platform]}, pas ${PLATFORM_LABELS[expected]}. Vérifiez la plateforme choisie ou collez le bon lien.`,
      );
    }
    return parsed;
  }

  // ── Lecture publique ────────────────────────

  async listPublic(query: PublicLivesQueryDto) {
    await this.refreshOnRead();
    const now = Date.now();
    const upcoming: Prisma.LiveStreamWhereInput = {
      status: LiveStatus.SCHEDULED,
      scheduledAt: { not: null, lte: new Date(now + UPCOMING_WINDOW_MS) },
    };
    let statusFilter: Prisma.LiveStreamWhereInput;
    if (query.status === LiveStatus.LIVE)
      statusFilter = { status: LiveStatus.LIVE };
    else if (query.status === LiveStatus.SCHEDULED)
      statusFilter = {
        status: LiveStatus.SCHEDULED,
        scheduledAt: { not: null },
      };
    else statusFilter = { OR: [{ status: LiveStatus.LIVE }, upcoming] };
    const rows = await this.prisma.liveStream.findMany({
      where: { AND: [visibleLive(), statusFilter] },
      select: liveSelect,
      take: 100,
      orderBy: { createdAt: 'desc' },
    });
    return { items: await this.presentAll(sortLives(rows)) };
  }

  async findPublic(id: string) {
    await this.refreshOnRead();
    const row = await this.prisma.liveStream.findFirst({
      where: { AND: [{ id }, visibleLive()] },
      select: liveSelect,
    });
    if (!row)
      throw new NotFoundException(
        "Ce live n'est plus disponible. Il a peut-être été retiré par l'église.",
      );
    return presentLive(this.storage, row);
  }

  /** Lives en cours et à venir d'une église. */
  async listForOrganization(organizationId: string) {
    const org = await this.prisma.organization.findFirst({
      where: {
        id: organizationId,
        verificationStatus: VerificationStatus.VERIFIED,
        kind: OrganizationKind.CHURCH,
      },
      select: { id: true },
    });
    if (!org) throw new NotFoundException('Ministère introuvable.');
    await this.refreshOnRead();
    const rows = await this.prisma.liveStream.findMany({
      where: {
        AND: [
          visibleLive(),
          { organizationId },
          {
            OR: [
              { status: LiveStatus.LIVE },
              { status: LiveStatus.SCHEDULED, scheduledAt: { not: null } },
            ],
          },
        ],
      },
      select: liveSelect,
      take: 50,
    });
    return { items: await this.presentAll(sortLives(rows)) };
  }

  private presentAll(rows: LiveRow[]) {
    return Promise.all(rows.map((r) => presentLive(this.storage, r)));
  }

  // ── Gestion (back-office) ───────────────────

  private async load(id: string): Promise<LiveRow> {
    const row = await this.prisma.liveStream.findUnique({
      where: { id },
      select: liveSelect,
    });
    if (!row) throw new NotFoundException('Ce live est introuvable.');
    return row;
  }

  /** Un live de tout le ministère : administrateur du ministère ; d'une branche : responsable de la branche. */
  private async assertCanManage(
    userId: string,
    organizationId: string,
    branchId: string | null,
  ) {
    if (branchId)
      await this.access.assertBranchRole(userId, branchId, MANAGERS);
    else
      await this.access.assertOrgRole(userId, organizationId, [
        BranchRoleType.ORG_ADMIN,
      ]);
  }

  /** Branche du live : celle demandée (de ce ministère), sinon tout le ministère ou la branche du responsable. */
  private async resolveBranch(
    userId: string,
    organizationId: string,
    branchId: string | null | undefined,
  ): Promise<string | null> {
    if (branchId) {
      const branch = await this.prisma.branch.findUnique({
        where: { id: branchId },
        select: { organizationId: true, isActive: true },
      });
      if (
        !branch ||
        branch.organizationId !== organizationId ||
        !branch.isActive
      )
        throw new BadRequestException(
          "Cette branche n'appartient pas à ce ministère ou n'est plus active.",
        );
      return branchId;
    }
    const main = await this.access.mainBranch(organizationId);
    const roles = await this.access.rolesOnBranch(userId, main.id);
    if (roles.includes(BranchRoleType.ORG_ADMIN)) return null;
    const own = await this.prisma.branchRole.findFirst({
      where: {
        userId,
        role: BranchRoleType.BRANCH_ADMIN,
        branch: { organizationId, isActive: true },
      },
      select: { branchId: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!own)
      throw new ForbiddenException(
        "Vous n'avez pas les droits pour gérer les lives de ce ministère.",
      );
    return own.branchId;
  }

  private parseSchedule(value: string): Date {
    const date = new Date(value);
    if (
      Number.isNaN(date.getTime()) ||
      date.getTime() < Date.now() - SCHEDULE_TOLERANCE_MS
    )
      throw new BadRequestException(
        "L'heure prévue est déjà passée : choisissez une date à venir, ou « Maintenant ».",
      );
    if (date.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000)
      throw new BadRequestException(
        "L'heure prévue est trop lointaine : programmez le live dans l'année qui vient.",
      );
    return date;
  }

  async listManaged(
    userId: string,
    organizationId: string,
    query: ManageLivesQueryDto,
  ) {
    const main = await this.access.mainBranch(organizationId);
    const roles = await this.access.rolesOnBranch(userId, main.id);
    let scope: Prisma.LiveStreamWhereInput = { organizationId };
    if (!roles.includes(BranchRoleType.ORG_ADMIN)) {
      const own = await this.prisma.branchRole.findMany({
        where: {
          userId,
          role: { in: MANAGERS },
          branch: { organizationId },
        },
        select: { branchId: true },
      });
      if (own.length === 0)
        throw new ForbiddenException(
          "Vous n'avez pas les droits pour gérer les lives de ce ministère.",
        );
      const ids = await this.access.descendantIds(own.map((r) => r.branchId));
      scope = { organizationId, branchId: { in: ids } };
    }
    await this.refreshOnRead();
    const where: Prisma.LiveStreamWhereInput = {
      ...scope,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.liveStream.findMany({
        where,
        select: liveSelect,
        // LIVE, puis SCHEDULED, puis ENDED (ordre de l'énumération)
        orderBy: [
          { endedAt: { sort: 'desc', nulls: 'first' } },
          { scheduledAt: 'asc' },
          { createdAt: 'desc' },
        ],
        ...paginate(query),
      }),
      this.prisma.liveStream.count({ where }),
    ]);
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { liveTrusted: true },
    });
    return {
      items: await Promise.all(
        sortLives(rows).map((r) => presentManagedLive(this.storage, r)),
      ),
      total,
      page: query.page,
      limit: query.limit,
      /** Église autorisée à publier ses lives sans validation Eclesify */
      liveTrusted: org?.liveTrusted ?? false,
    };
  }

  async findManaged(userId: string, id: string) {
    const row = await this.load(id);
    await this.assertCanManage(userId, row.organizationId, row.branchId);
    return presentManagedLive(this.storage, row);
  }

  async create(userId: string, organizationId: string, dto: CreateLiveDto) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, liveTrusted: true },
    });
    if (!org) throw new NotFoundException('Ministère introuvable.');
    const branchId = await this.resolveBranch(
      userId,
      organizationId,
      dto.branchId,
    );
    await this.assertCanManage(userId, organizationId, branchId);
    const link = this.parseOrFail(dto.url, dto.platform);

    let scheduledAt: Date | null = null;
    if (!dto.startNow) {
      if (!dto.scheduledAt)
        throw new BadRequestException(
          'Indiquez la date et l’heure du live, ou choisissez « Maintenant ».',
        );
      scheduledAt = this.parseSchedule(dto.scheduledAt);
    }
    const now = new Date();
    const created = await this.prisma.liveStream.create({
      data: {
        organizationId,
        branchId,
        platform: link.platform,
        url: link.url,
        videoId: link.videoId,
        title: dto.title,
        description: dto.description ?? null,
        status: dto.startNow ? LiveStatus.LIVE : LiveStatus.SCHEDULED,
        scheduledAt: dto.startNow ? now : scheduledAt,
        startedAt: dto.startNow ? now : null,
        createdById: userId,
        // Église non autorisée : relu par l'équipe Eclesify avant d'être visible
        reviewStatus: org.liveTrusted
          ? LiveReviewStatus.APPROVED
          : LiveReviewStatus.PENDING,
      },
      select: liveSelect,
    });
    await this.log(userId, 'live.create', created, {
      platform: created.platform,
      status: created.status,
      reviewStatus: created.reviewStatus,
    });
    this.emit(
      created,
      created.status === LiveStatus.LIVE
        ? REALTIME_EVENTS.started
        : REALTIME_EVENTS.scheduled,
    );
    return presentManagedLive(this.storage, created);
  }

  async update(userId: string, id: string, dto: UpdateLiveDto) {
    const row = await this.load(id);
    await this.assertCanManage(userId, row.organizationId, row.branchId);
    const data: Prisma.LiveStreamUncheckedUpdateInput = {};
    if (dto.url !== undefined || dto.platform !== undefined) {
      const link = this.parseOrFail(dto.url ?? row.url, dto.platform);
      data.platform = link.platform;
      data.url = link.url;
      data.videoId = link.videoId;
      data.youtubeCheckedAt = null;
      // Nouveau lien d'une église non autorisée : nouvelle validation Eclesify
      if (link.url !== row.url && !row.organization.liveTrusted) {
        data.reviewStatus = LiveReviewStatus.PENDING;
        data.reviewReason = null;
        data.reviewedAt = null;
        data.reviewedById = null;
      }
    }
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.branchId !== undefined && dto.branchId !== row.branchId) {
      const branchId = dto.branchId
        ? await this.resolveBranch(userId, row.organizationId, dto.branchId)
        : null;
      await this.assertCanManage(userId, row.organizationId, branchId);
      data.branchId = branchId;
    }
    if (dto.scheduledAt !== undefined) {
      if (row.status !== LiveStatus.SCHEDULED && dto.scheduledAt !== null)
        throw new ConflictException(
          row.status === LiveStatus.LIVE
            ? 'Ce live est déjà en direct : inutile de le reprogrammer.'
            : 'Ce live est terminé : créez un nouveau live pour le reprogrammer.',
        );
      data.scheduledAt =
        dto.scheduledAt === null ? null : this.parseSchedule(dto.scheduledAt);
    }
    const updated = await this.prisma.liveStream.update({
      where: { id },
      data,
      select: liveSelect,
    });
    await this.log(userId, 'live.update', updated, {
      fields: Object.keys(dto),
      ...(updated.reviewStatus !== row.reviewStatus
        ? { reviewStatus: updated.reviewStatus }
        : {}),
    });
    if (updated.status !== LiveStatus.ENDED) {
      // Repassé en validation : il disparaît pour les fidèles qui le voyaient
      if (isPubliclyVisible(row) && !isPubliclyVisible(updated))
        this.emitEnded(row);
      else this.emit(updated, REALTIME_EVENTS.updated);
    }
    return presentManagedLive(this.storage, updated);
  }

  /** « Passer en direct ». */
  async start(userId: string, id: string) {
    const row = await this.load(id);
    await this.assertCanManage(userId, row.organizationId, row.branchId);
    if (row.status === LiveStatus.LIVE)
      return presentManagedLive(this.storage, row);
    if (row.status === LiveStatus.ENDED)
      throw new ConflictException(
        'Ce live est terminé. Pour une nouvelle diffusion, créez un nouveau live.',
      );
    const updated = await this.transition(row, {
      status: LiveStatus.LIVE,
      startedAt: new Date(),
    });
    await this.log(userId, 'live.start', updated ?? row);
    return presentManagedLive(this.storage, updated ?? (await this.load(id)));
  }

  /** « Terminer ». */
  async end(userId: string, id: string) {
    const row = await this.load(id);
    await this.assertCanManage(userId, row.organizationId, row.branchId);
    if (row.status === LiveStatus.ENDED)
      return presentManagedLive(this.storage, row);
    const updated = await this.transition(row, {
      status: LiveStatus.ENDED,
      endedAt: new Date(),
    });
    await this.log(userId, 'live.end', updated ?? row);
    return presentManagedLive(this.storage, updated ?? (await this.load(id)));
  }

  async remove(userId: string, id: string) {
    const row = await this.load(id);
    await this.assertCanManage(userId, row.organizationId, row.branchId);
    await this.prisma.liveStream.delete({ where: { id } });
    await this.log(userId, 'live.delete', row, { platform: row.platform });
    if (row.status !== LiveStatus.ENDED) this.emitEnded(row);
  }

  // ── Super Admin ─────────────────────────────

  async listForAdmin(organizationId: string, query: ManageLivesQueryDto) {
    await this.refreshOnRead();
    const where: Prisma.LiveStreamWhereInput = {
      organizationId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.liveStream.findMany({
        where,
        select: liveSelect,
        orderBy: [
          { endedAt: { sort: 'desc', nulls: 'first' } },
          { createdAt: 'desc' },
        ],
        ...paginate(query),
      }),
      this.prisma.liveStream.count({ where }),
    ]);
    return {
      items: await Promise.all(
        sortLives(rows).map((r) => presentManagedLive(this.storage, r)),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async moderate(adminId: string, id: string, dto: ModerateLiveDto) {
    const row = await this.load(id);
    if (dto.action === 'end') {
      if (row.status !== LiveStatus.ENDED)
        await this.transition(row, {
          status: LiveStatus.ENDED,
          endedAt: new Date(),
        });
      await this.log(adminId, 'live.admin_end', row, {
        reason: dto.reason ?? null,
      });
    } else {
      const hide = dto.action === 'hide';
      const updated = await this.prisma.liveStream.update({
        where: { id },
        data: {
          hiddenByAdmin: hide,
          adminHiddenReason: hide ? dto.reason : null,
          adminHiddenAt: hide ? new Date() : null,
        },
        select: liveSelect,
      });
      await this.log(
        adminId,
        hide ? 'live.admin_hide' : 'live.admin_unhide',
        row,
        {
          reason: dto.reason ?? null,
        },
      );
      // Masqué : les fidèles le voient disparaître ; réaffiché : il revient s'il n'est pas terminé
      if (hide) this.emitEnded(row);
      else if (updated.status === LiveStatus.LIVE)
        this.emit(updated, REALTIME_EVENTS.started);
      else if (updated.status === LiveStatus.SCHEDULED)
        this.emit(updated, REALTIME_EVENTS.scheduled);
    }
    return presentManagedLive(this.storage, await this.load(id));
  }

  // ── Validation Eclesify ─────────────────────

  /** File « Lives à valider » (les plus anciens d'abord), tous ministères. */
  async listPendingReview(query: PendingLivesQueryDto) {
    await this.refreshOnRead();
    const where: Prisma.LiveStreamWhereInput = {
      reviewStatus: query.reviewStatus ?? LiveReviewStatus.PENDING,
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
    };
    const [rows, total, pending] = await this.prisma.$transaction([
      this.prisma.liveStream.findMany({
        where,
        select: liveSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.liveStream.count({ where }),
      this.prisma.liveStream.count({
        where: { reviewStatus: LiveReviewStatus.PENDING },
      }),
    ]);
    return {
      items: await Promise.all(
        rows.map(async (r) => ({
          ...(await presentManagedLive(this.storage, r)),
          organizationTrusted: r.organization.liveTrusted,
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
      pending,
    };
  }

  /** Lives en attente de validation (badge de la console). */
  pendingReviewCount() {
    return this.prisma.liveStream.count({
      where: { reviewStatus: LiveReviewStatus.PENDING },
    });
  }

  /**
   * Approuver (le live devient visible : live.started si son heure est passée, sinon
   * live.scheduled) ou refuser (motif obligatoire, communiqué à l'église).
   */
  async review(adminId: string, id: string, dto: ReviewLiveDto) {
    const row = await this.load(id);
    const approve = dto.action === 'approve';
    if (!approve && !dto.reason)
      throw new BadRequestException(
        "Indiquez le motif du refus : il sera communiqué à l'église.",
      );
    const updated = await this.prisma.liveStream.update({
      where: { id },
      data: {
        reviewStatus: approve
          ? LiveReviewStatus.APPROVED
          : LiveReviewStatus.REJECTED,
        reviewReason: approve ? null : dto.reason,
        reviewedAt: new Date(),
        reviewedById: adminId,
      },
      select: liveSelect,
    });
    await this.log(adminId, approve ? 'live.approve' : 'live.reject', row, {
      reason: dto.reason ?? null,
    });
    if (!approve) {
      if (isPubliclyVisible(row) && row.status !== LiveStatus.ENDED)
        this.emitEnded(row);
    } else if (row.reviewStatus !== LiveReviewStatus.APPROVED) {
      const now = new Date();
      if (
        updated.status === LiveStatus.SCHEDULED &&
        updated.scheduledAt &&
        updated.scheduledAt <= now &&
        updated.scheduledAt.getTime() > now.getTime() - LIVE_MAX_DURATION_MS
      ) {
        // L'heure est passée pendant la validation : il passe en direct maintenant
        await this.transition(updated, {
          status: LiveStatus.LIVE,
          startedAt: now,
        });
      } else if (updated.status === LiveStatus.LIVE)
        this.emit(updated, REALTIME_EVENTS.started);
      else if (updated.status === LiveStatus.SCHEDULED)
        this.emit(updated, REALTIME_EVENTS.scheduled);
    }
    return presentManagedLive(this.storage, await this.load(id));
  }

  /** Autoriser (ou non) un ministère à publier ses lives sans validation. */
  async setLiveTrust(
    adminId: string,
    organizationId: string,
    trusted: boolean,
  ) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, liveTrusted: true },
    });
    if (!org) throw new NotFoundException('Ministère introuvable.');
    await this.prisma.organization.update({
      where: { id: organizationId },
      data: { liveTrusted: trusted },
    });
    await this.audit.log({
      actorId: adminId,
      action: trusted
        ? 'organization.live_trust_grant'
        : 'organization.live_trust_revoke',
      entityType: 'organization',
      entityId: organizationId,
      data: { previous: org.liveTrusted, liveTrusted: trusted },
    });
    // Autoriser le ministère valide aussi ses lives encore en attente : sinon un live créé juste
    // avant l'autorisation resterait invisible (et sans notification) jusqu'à une validation à part.
    let approvedPending = 0;
    if (trusted) {
      const pending = await this.prisma.liveStream.findMany({
        where: {
          organizationId,
          reviewStatus: LiveReviewStatus.PENDING,
          status: { not: LiveStatus.ENDED },
        },
        select: { id: true },
      });
      for (const live of pending) {
        await this.review(adminId, live.id, { action: 'approve' });
        approvedPending++;
      }
    }
    return { organizationId, liveTrusted: trusted, approvedPending };
  }

  // ── Transitions et temps réel ───────────────

  /**
   * Change le statut seulement si le live est toujours dans l'état lu (pas de double transition
   * entre la tâche planifiée et un clic), puis émet l'événement. Renvoie null si rien n'a changé.
   */
  async transition(row: LiveRow, next: Transition): Promise<LiveRow | null> {
    const { count } = await this.prisma.liveStream.updateMany({
      where: { id: row.id, status: row.status },
      data: next,
    });
    if (count === 0) return null;
    const updated = await this.load(row.id);
    if (next.status === LiveStatus.ENDED) this.emitEnded(updated);
    else if (next.status === LiveStatus.LIVE && row.status !== LiveStatus.LIVE)
      this.emit(updated, REALTIME_EVENTS.started);
    else this.emit(updated, REALTIME_EVENTS.updated);
    return updated;
  }

  private emit(row: LiveRow, event: string) {
    if (!isPubliclyVisible(row)) return;
    void presentLive(this.storage, row)
      .then((live) => this.realtime.broadcast(event, live))
      .catch(() => undefined);
  }

  /** Fin ou disparition d'un live, seulement s'il a pu être vu (validé par Eclesify). */
  private emitEnded(row: {
    id: string;
    organizationId: string;
    reviewStatus: LiveReviewStatus;
  }) {
    if (row.reviewStatus !== LiveReviewStatus.APPROVED) return;
    this.realtime.broadcast(REALTIME_EVENTS.ended, {
      id: row.id,
      organizationId: row.organizationId,
    });
  }

  private log(
    actorId: string,
    action: string,
    row: LiveRow,
    extra: Record<string, Prisma.InputJsonValue | null> = {},
  ) {
    return this.audit.log({
      actorId,
      action,
      entityType: 'live',
      entityId: row.id,
      data: {
        organizationId: row.organizationId,
        branchId: row.branchId,
        title: row.title,
        ...extra,
      },
    });
  }

  /**
   * Passages automatiques : programmé → en direct à l'heure prévue ; en direct → terminé
   * après 6 h sans « Terminer » ; programmé depuis plus de 6 h sans démarrer → terminé.
   */
  async refreshStatuses(now = new Date()): Promise<number> {
    const limit = new Date(now.getTime() - LIVE_MAX_DURATION_MS);
    const due = await this.prisma.liveStream.findMany({
      where: {
        OR: [
          { status: LiveStatus.SCHEDULED, scheduledAt: { lte: now } },
          { status: LiveStatus.LIVE, startedAt: { lte: limit } },
          {
            status: LiveStatus.LIVE,
            startedAt: null,
            updatedAt: { lte: limit },
          },
        ],
      },
      select: liveSelect,
      take: 200,
    });
    let changed = 0;
    for (const row of due) {
      const next: Transition =
        row.status === LiveStatus.SCHEDULED &&
        row.scheduledAt &&
        row.scheduledAt > limit
          ? { status: LiveStatus.LIVE, startedAt: now }
          : { status: LiveStatus.ENDED, endedAt: now };
      try {
        if (await this.transition(row, next)) changed++;
      } catch (error) {
        this.logger.warn(
          `Live ${row.id} : passage automatique reporté (${String(error)})`,
        );
      }
    }
    return changed;
  }

  /** Les lectures rafraîchissent les statuts (au plus toutes les 15 s), en plus de la tâche planifiée. */
  private async refreshOnRead() {
    if (Date.now() - this.lastRefresh < READ_REFRESH_MS) return;
    this.lastRefresh = Date.now();
    this.refreshing ??= this.refreshStatuses()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => (this.refreshing = undefined));
    await this.refreshing;
  }
}

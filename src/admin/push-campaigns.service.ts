import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { Env } from '../config/env.validation';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushAudience, PushAudienceService } from '../push/push-audience';
import { personalize, pushData } from '../push/push-text';
import { PushWorker } from '../push/push-worker';
import { PUSH_SENDER, PushSender } from '../push/push.types';
import {
  CreatePushCampaignDto,
  PushAudienceDto,
  PushCampaignListQueryDto,
  PushCampaignQueryDto,
  PushMessageDto,
} from './dto/push.dto';

/** Programmation : au plus 90 jours à l'avance, au moins 1 minute. */
const MAX_SCHEDULE_DAYS = 90;
const MIN_SCHEDULE_MS = 60_000;
/** Anti-doublon : même titre + même message dans ce délai. */
const DUPLICATE_WINDOW_MS = 10 * 60_000;
/** Un envoi de test ne dépasse jamais ce nombre d'appareils du Super Admin. */
const TEST_MAX_DEVICES = 10;

@Injectable()
export class PushCampaignsService {
  private readonly logger = new Logger(PushCampaignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly audiences: PushAudienceService,
    private readonly worker: PushWorker,
    private readonly config: ConfigService<Env, true>,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
  ) {}

  status() {
    return { available: this.sender.available, driver: this.sender.name };
  }

  private ensureAvailable() {
    if (!this.sender.available) {
      throw new ServiceUnavailableException(
        'Les notifications push ne sont pas configurées sur le serveur (identifiants Firebase manquants).',
      );
    }
  }

  /** Critères d'audience propres : ne garde que ce qui sert au mode choisi. */
  private normalize(dto: PushAudienceDto): PushAudience {
    if (dto.mode === 'all') return { mode: 'all' };
    if (dto.mode === 'users') {
      if (!dto.userIds?.length) {
        throw new BadRequestException('Choisissez au moins un fidèle.');
      }
      return { mode: 'users', userIds: dto.userIds };
    }
    const {
      mode,
      countries,
      cities,
      organizationIds,
      branchIds,
      activity,
      platforms,
    } = dto;
    return {
      mode,
      ...(countries?.length ? { countries } : {}),
      ...(cities?.length ? { cities } : {}),
      ...(organizationIds?.length ? { organizationIds } : {}),
      ...(branchIds?.length ? { branchIds } : {}),
      ...(activity ? { activity } : {}),
      ...(platforms?.length ? { platforms } : {}),
    };
  }

  async audienceSummary(dto: PushAudienceDto, lang?: string) {
    const audience = this.normalize(dto);
    const counts = await this.audiences.count(audience, { lang });
    const where = await this.audiences.where(audience, { lang });
    const [sample, byPlatform] = await Promise.all([
      this.prisma.pushDevice.findMany({
        where,
        distinct: ['userId'],
        take: 5,
        select: { user: { select: { firstName: true, lastName: true } } },
      }),
      this.prisma.pushDevice.groupBy({
        by: ['platform'],
        where,
        _count: { _all: true },
      }),
    ]);
    return {
      ...counts,
      platforms: Object.fromEntries(
        byPlatform.map((p) => [p.platform, p._count._all]),
      ),
      sample: sample.map((s) =>
        [s.user.firstName, s.user.lastName].filter(Boolean).join(' '),
      ),
    };
  }

  /** Cities connues (villes des églises), pour le sélecteur de l'audience. */
  async cities() {
    const rows = await this.prisma.branch.findMany({
      where: { city: { not: null }, isActive: true },
      distinct: ['city'],
      orderBy: { city: 'asc' },
      select: { city: true },
      take: 500,
    });
    return rows.map((r) => r.city!).filter(Boolean);
  }

  /** Test : la même notification, envoyée uniquement aux appareils du Super Admin connecté. */
  async sendTest(userId: string, dto: PushMessageDto) {
    this.ensureAvailable();
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        firstName: true,
        lastName: true,
        pushDevices: {
          orderBy: { lastSeenAt: 'desc' },
          take: TEST_MAX_DEVICES,
          select: { token: true },
        },
      },
    });
    if (me.pushDevices.length === 0) {
      throw new BadRequestException(
        'Aucun appareil enregistré pour votre compte : connectez-vous à l’app mobile avec ce compte pour recevoir un test.',
      );
    }
    let sent = 0;
    let failed = 0;
    for (const device of me.pushDevices) {
      const result = await this.sender.send({
        token: device.token,
        title: `[Test] ${personalize(dto.title, me)}`,
        body: personalize(dto.body, me),
        ...(dto.imageUrl ? { imageUrl: dto.imageUrl } : {}),
        data: pushData(null, dto.route),
      });
      if (result.ok) sent++;
      else {
        failed++;
        if (result.invalidToken) {
          await this.prisma.pushDevice.deleteMany({
            where: { token: device.token },
          });
        }
      }
    }
    try {
      await this.audit.log({
        actorId: userId,
        action: 'push.test',
        entityType: 'push_campaign',
        data: { title: dto.title },
      });
    } catch (error) {
      this.logger.warn(
        `Audit du test non enregistré : ${String((error as Error).message).slice(0, 200)}`,
      );
    }
    if (sent === 0) {
      throw new BadRequestException(
        'Le test n’a pas pu être envoyé. Vérifiez la configuration Firebase du serveur.',
      );
    }
    return { sent, failed };
  }

  async create(userId: string, dto: CreatePushCampaignDto) {
    this.ensureAvailable();
    let scheduledAt: Date | null = null;
    if (dto.scheduledAt) {
      scheduledAt = new Date(dto.scheduledAt);
      const delta = scheduledAt.getTime() - Date.now();
      if (delta < MIN_SCHEDULE_MS) {
        throw new BadRequestException(
          'Choisissez une date d’envoi dans le futur (au moins une minute).',
        );
      }
      if (delta > MAX_SCHEDULE_DAYS * 86_400_000) {
        throw new BadRequestException(
          `La programmation ne peut pas dépasser ${MAX_SCHEDULE_DAYS} jours.`,
        );
      }
    }
    const audience = this.normalize(dto.audience);
    const counts = await this.audiences.count(audience, { lang: dto.lang });
    if (counts.devices === 0) {
      throw new BadRequestException(
        'Aucun appareil à notifier avec ces critères.',
      );
    }
    // Anti-abus : quota quotidien par Super Admin, et refus d'un doublon immédiat
    const limit = this.config.get('PUSH_MAX_CAMPAIGNS_PER_DAY', {
      infer: true,
    });
    const today = await this.prisma.pushCampaign.count({
      where: {
        createdById: userId,
        createdAt: { gte: new Date(Date.now() - 86_400_000) },
      },
    });
    if (today >= limit) {
      throw new HttpException(
        `Limite atteinte : ${limit} notifications par 24 heures. Réessayez plus tard.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const duplicate = await this.prisma.pushCampaign.findFirst({
      where: {
        createdById: userId,
        title: dto.title,
        body: dto.body,
        status: { not: 'CANCELED' },
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(
        'Cette notification vient déjà d’être envoyée. Modifiez le texte ou patientez quelques minutes.',
      );
    }
    const filters = JSON.parse(
      JSON.stringify(audience),
    ) as Prisma.InputJsonValue;
    const campaign = await this.prisma.pushCampaign.create({
      data: {
        createdById: userId,
        title: dto.title,
        body: dto.body,
        imageUrl: dto.imageUrl ?? null,
        route: dto.route ?? null,
        lang: dto.lang ?? null,
        filters,
        status: scheduledAt ? 'SCHEDULED' : 'QUEUED',
        scheduledAt,
        // Estimation : les chiffres définitifs sont figés à l'envoi
        recipientCount: counts.recipients,
        deviceCount: counts.devices,
      },
    });
    await this.audit.log({
      actorId: userId,
      action: 'push.send',
      entityType: 'push_campaign',
      entityId: campaign.id,
      data: {
        title: dto.title,
        recipients: counts.recipients,
        devices: counts.devices,
        scheduledAt: scheduledAt?.toISOString() ?? null,
        audience: filters,
      },
    });
    this.worker.kick();
    return campaign;
  }

  /** Annule une campagne programmée (ou en file, avant que ses appareils ne soient figés). */
  async cancel(userId: string, id: string) {
    const result = await this.prisma.pushCampaign.updateMany({
      where: {
        id,
        status: { in: ['SCHEDULED', 'QUEUED'] },
        materializedAt: null,
      },
      data: { status: 'CANCELED', finishedAt: new Date() },
    });
    if (result.count === 0) {
      const exists = await this.prisma.pushCampaign.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Notification introuvable.');
      throw new ConflictException(
        'Cette notification est déjà en cours d’envoi ou terminée : elle ne peut plus être annulée.',
      );
    }
    await this.audit.log({
      actorId: userId,
      action: 'push.cancel',
      entityType: 'push_campaign',
      entityId: id,
    });
    return { canceled: true };
  }

  private present<
    T extends { sentCount: number; failedCount: number; deviceCount: number },
  >(c: T) {
    return {
      ...c,
      pendingCount: Math.max(0, c.deviceCount - c.sentCount - c.failedCount),
    };
  }

  async list(query: PushCampaignListQueryDto) {
    const where: Prisma.PushCampaignWhereInput = {};
    // Les messages ciblés (commandes boutique) ne sont jamais listés : ce ne sont pas des campagnes
    if (query.kind === 'manual') where.kind = 'MANUAL';
    else if (query.kind === 'auto') {
      where.kind = { in: ['AUTO', 'AUTO_DISCOVERY', 'COMPANION'] };
    } else where.kind = { not: 'TRANSACTIONAL' };
    if (query.status) where.status = query.status;
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { body: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (query.from || query.to) {
      const to = query.to ? new Date(query.to) : undefined;
      // Une date seule (AAAA-MM-JJ) inclut toute la journée
      if (to && query.to!.length <= 10) to.setUTCDate(to.getUTCDate() + 1);
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(to ? { lt: to } : {}),
      };
    }
    const sort = query.sort ?? 'createdAt';
    const order = query.order ?? 'desc';
    const orderBy: Prisma.PushCampaignOrderByWithRelationInput[] = [
      { [sort]: order },
    ];
    if (sort !== 'createdAt') orderBy.push({ createdAt: 'desc' });
    const [rows, total] = await Promise.all([
      this.prisma.pushCampaign.findMany({
        where,
        orderBy,
        ...paginate(query),
        include: {
          createdBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.prisma.pushCampaign.count({ where }),
    ]);
    return {
      items: rows.map((r) => this.present(r)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async detail(id: string, query: PushCampaignQueryDto) {
    const campaign = await this.prisma.pushCampaign.findUnique({
      where: { id },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });
    if (!campaign) throw new NotFoundException('Notification introuvable.');
    const where: Prisma.PushDeliveryWhereInput = {
      campaignId: id,
      ...(query.status ? { status: query.status } : {}),
    };
    const [deliveries, total] = await Promise.all([
      this.prisma.pushDelivery.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paginate(query),
        // Le jeton FCM n'est jamais renvoyé à la console
        select: {
          id: true,
          userId: true,
          status: true,
          attempts: true,
          error: true,
          sentAt: true,
        },
      }),
      this.prisma.pushDelivery.count({ where }),
    ]);
    return {
      campaign: this.present(campaign),
      deliveries: {
        items: deliveries,
        total,
        page: query.page,
        limit: query.limit,
      },
    };
  }
}

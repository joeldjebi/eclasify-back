import {
  BadRequestException,
  RequestTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import {
  paginate,
  PaginationQueryDto,
} from '../common/dto/pagination-query.dto';
import { Env } from '../config/env.validation';
import { Prisma } from '../generated/prisma/client';
import { CampaignWorker } from '../mail/campaign-worker';
import {
  MailService,
  MailTimeoutError,
  withTimeout,
} from '../mail/mail.service';
import { renderInformation } from '../mail/templates';
import { PrismaService } from '../prisma/prisma.service';
import {
  AudienceDto,
  CampaignRecipientsQueryDto,
  CreateCampaignDto,
  PreviewDto,
  TestSendDto,
} from './dto/communications.dto';

/** Un ministère est « actif » s'il a publié un message ces 90 derniers jours. */
export const ACTIVE_WINDOW_DAYS = 90;

/** Délai maximal de l'écriture d'audit après un e-mail de test. */
const AUDIT_TIMEOUT_MS = 3_000;

export interface ResolvedAudience {
  organizations: number;
  recipients: {
    userId: string;
    email: string;
    name: string | null;
    locale: string | null;
    organizations: string[];
  }[];
}

@Injectable()
export class CommunicationsService {
  private readonly logger = new Logger(CommunicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly worker: CampaignWorker,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private organizationWhere(
    audience: AudienceDto,
  ): Prisma.OrganizationWhereInput {
    if (audience.mode === 'all') return {};
    if (audience.mode === 'selection') {
      if (!audience.organizationIds?.length) {
        throw new BadRequestException('Choisissez au moins un ministère.');
      }
      return { id: { in: audience.organizationIds } };
    }
    const where: Prisma.OrganizationWhereInput = {};
    if (audience.countries?.length) {
      where.country = {
        iso2: { in: audience.countries.map((c) => c.toUpperCase()) },
      };
    }
    if (audience.verificationStatuses?.length) {
      where.verificationStatus = { in: audience.verificationStatuses };
    }
    if (audience.activity) {
      const recent: Prisma.OrganizationWhereInput = {
        branches: {
          some: {
            teachings: {
              some: {
                status: 'PUBLISHED',
                publishedAt: {
                  gte: new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000),
                },
              },
            },
          },
        },
      };
      if (audience.activity === 'active') Object.assign(where, recent);
      else where.NOT = recent;
    }
    return where;
  }

  /**
   * Destinataires réels : administrateurs (ORG_ADMIN) des ministères choisis, comptes actifs
   * avec une adresse vérifiée, dédoublonnés (une personne qui administre plusieurs ministères
   * ne reçoit qu'un e-mail).
   */
  async resolveAudience(audience: AudienceDto): Promise<ResolvedAudience> {
    const organizations = await this.prisma.organization.findMany({
      // Les chaînes de serviteurs n'ont ni administrateur ni ministère à informer
      where: {
        AND: [{ kind: 'CHURCH' }, this.organizationWhere(audience)],
      },
      select: { id: true },
    });
    if (organizations.length === 0) return { organizations: 0, recipients: [] };
    const roles = await this.prisma.branchRole.findMany({
      where: {
        role: 'ORG_ADMIN',
        branch: { organizationId: { in: organizations.map((o) => o.id) } },
        user: {
          status: 'ACTIVE',
          email: { not: null },
          emailVerifiedAt: { not: null },
        },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            locale: true,
          },
        },
        branch: { select: { organization: { select: { name: true } } } },
      },
    });
    const byEmail = new Map<string, ResolvedAudience['recipients'][number]>();
    for (const { user, branch } of roles) {
      const email = user.email!.toLowerCase();
      const existing = byEmail.get(email);
      const orgName = branch.organization.name;
      if (existing) {
        if (!existing.organizations.includes(orgName)) {
          existing.organizations.push(orgName);
        }
        continue;
      }
      byEmail.set(email, {
        userId: user.id,
        email,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ') || null,
        locale: user.locale,
        organizations: [orgName],
      });
    }
    return {
      organizations: organizations.length,
      recipients: [...byEmail.values()],
    };
  }

  async audienceSummary(audience: AudienceDto) {
    const { organizations, recipients } = await this.resolveAudience(audience);
    return {
      organizations,
      count: recipients.length,
      /** Pause entre deux e-mails d'une campagne : sert à estimer la durée d'envoi. */
      intervalMs: this.config.get('MAIL_CAMPAIGN_INTERVAL_MS', { infer: true }),
      sample: recipients.slice(0, 5).map((r) => ({
        name: r.name,
        email: r.email,
        organizations: r.organizations,
      })),
    };
  }

  preview(dto: PreviewDto) {
    return renderInformation({
      lang: dto.lang ?? 'fr',
      subject: dto.subject,
      bodyMarkdown: dto.body,
    });
  }

  /** Test : le même e-mail, envoyé uniquement à l'adresse du Super Admin connecté. */
  async sendTest(userId: string, dto: TestSendDto) {
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, locale: true },
    });
    if (!me.email) {
      throw new BadRequestException(
        'Ajoutez une adresse e-mail à votre profil pour recevoir un test.',
      );
    }
    const lang = me.locale === 'en' ? 'en' : 'fr';
    try {
      await this.mail.sendNow({
        to: me.email,
        ...renderInformation({
          lang,
          subject: `[Test] ${dto.subject}`,
          bodyMarkdown: dto.body,
        }),
        ...(dto.replyTo ? { replyTo: dto.replyTo } : {}),
      });
    } catch (error) {
      // Cause technique dans le journal du serveur (jamais renvoyée au client) pour le diagnostic
      const e = error as {
        code?: string;
        responseCode?: number;
        message?: string;
      };
      this.logger.error(
        `E-mail de test non envoyé (${this.mail.driver}) : ${e.code ?? ''} ${e.responseCode ?? ''} ${String(e.message ?? error).slice(0, 200)}`,
      );
      if (error instanceof MailTimeoutError) {
        throw new RequestTimeoutException(
          'Le serveur e-mail n’a pas répondu à temps. Le message est peut-être déjà arrivé : vérifiez votre boîte avant de réessayer.',
        );
      }
      throw new BadRequestException(
        'Le test n’a pas pu être envoyé. Vérifiez la configuration e-mail du serveur.',
      );
    }
    // L'e-mail est parti : la trace d'audit ne doit ni retarder ni faire échouer la réponse
    try {
      await withTimeout(
        this.audit.log({
          actorId: userId,
          action: 'communication.test',
          entityType: 'mail_campaign',
          data: { subject: dto.subject },
        }),
        AUDIT_TIMEOUT_MS,
      );
    } catch (error) {
      this.logger.warn(
        `Audit du test non enregistré : ${String((error as Error).message).slice(0, 200)}`,
      );
    }
    return { sentTo: me.email };
  }

  /** Enregistre la campagne et ses destinataires, puis lance l'envoi en arrière-plan. */
  async create(userId: string, dto: CreateCampaignDto) {
    const { recipients } = await this.resolveAudience(dto.audience);
    if (recipients.length === 0) {
      throw new BadRequestException(
        'Aucun administrateur à qui écrire avec ces critères.',
      );
    }
    const campaign = await this.prisma.mailCampaign.create({
      data: {
        createdById: userId,
        subject: dto.subject,
        body: dto.body,
        replyTo: dto.replyTo ?? null,
        filters: JSON.parse(
          JSON.stringify(dto.audience),
        ) as Prisma.InputJsonValue,
        recipientCount: recipients.length,
        recipients: {
          create: recipients.map((r) => ({
            userId: r.userId,
            email: r.email,
            name: r.name,
            organizations: r.organizations,
            locale: r.locale,
          })),
        },
      },
    });
    await this.audit.log({
      actorId: userId,
      action: 'communication.send',
      entityType: 'mail_campaign',
      entityId: campaign.id,
      data: {
        subject: dto.subject,
        recipientCount: recipients.length,
        audience: JSON.parse(
          JSON.stringify(dto.audience),
        ) as Prisma.InputJsonValue,
      },
    });
    this.worker.kick();
    return this.present(campaign);
  }

  private present(
    c:
      | Prisma.MailCampaignGetPayload<{
          include: {
            createdBy: {
              select: {
                id: true;
                firstName: true;
                lastName: true;
                email: true;
              };
            };
          };
        }>
      | Prisma.MailCampaignGetPayload<object>,
  ) {
    const { body, ...rest } = c;
    void body;
    return {
      ...rest,
      pendingCount: Math.max(0, c.recipientCount - c.sentCount - c.failedCount),
    };
  }

  async list(query: PaginationQueryDto) {
    const [rows, total] = await Promise.all([
      this.prisma.mailCampaign.findMany({
        orderBy: { createdAt: 'desc' },
        ...paginate(query),
        include: {
          createdBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.prisma.mailCampaign.count(),
    ]);
    return {
      items: rows.map((r) => this.present(r)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async detail(id: string, query: CampaignRecipientsQueryDto) {
    const campaign = await this.prisma.mailCampaign.findUnique({
      where: { id },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });
    if (!campaign) throw new NotFoundException('Campagne introuvable.');
    const where: Prisma.MailCampaignRecipientWhereInput = {
      campaignId: id,
      ...(query.status ? { status: query.status } : {}),
    };
    const [recipients, total] = await Promise.all([
      this.prisma.mailCampaignRecipient.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...paginate(query),
        select: {
          id: true,
          email: true,
          name: true,
          organizations: true,
          status: true,
          attempts: true,
          error: true,
          sentAt: true,
        },
      }),
      this.prisma.mailCampaignRecipient.count({ where }),
    ]);
    return {
      // Le corps est montré au détail (pas dans la liste)
      campaign: { ...this.present(campaign), body: campaign.body },
      recipients: {
        items: recipients,
        total,
        page: query.page,
        limit: query.limit,
      },
    };
  }
}

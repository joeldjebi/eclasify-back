import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushAudience, PushAudienceService } from './push-audience';
import { PushAutoService } from './push-auto.service';
import { PushCompanionService } from './push-companion.service';
import { personalize, pushData } from './push-text';
import { PUSH_SENDER, PushSender } from './push.types';

/** Tentatives par appareil avant de le déclarer en échec (pannes passagères seulement). */
export const PUSH_MAX_ATTEMPTS = 2;
/** Envois simultanés vers FCM dans un lot. */
const CONCURRENCY = 25;
/** Fréquence de la vérification des campagnes programmées. */
const POLL_MS = 30_000;
const MATERIALIZE_PAGE = 2000;

/**
 * File des notifications push (Super Admin). Une campagne programmée passe en QUEUED à l'heure
 * dite ; ses appareils sont alors figés en base (PUSH_DELIVERIES, PENDING), puis envoyés par lots
 * de PUSH_BATCH_SIZE en arrière-plan. Reprise automatique après redémarrage ; verrou SKIP LOCKED
 * pour que deux instances ne prennent jamais le même appareil.
 */
@Injectable()
export class PushWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger('Push');
  private loop: Promise<void> | null = null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audience: PushAudienceService,
    private readonly auto: PushAutoService,
    private readonly companion: PushCompanionService,
    private readonly config: ConfigService<Env, true>,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
  ) {}

  private get enabled(): boolean {
    return this.config.get('PUSH_WORKER', { infer: true });
  }

  async onApplicationBootstrap() {
    if (!this.enabled) return;
    await this.prisma.pushDelivery.updateMany({
      where: { status: 'SENDING' },
      data: { status: 'PENDING' },
    });
    this.timer = setInterval(() => this.kick(), POLL_MS);
    this.timer.unref();
    this.kick();
  }

  async beforeApplicationShutdown() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.loop?.catch(() => undefined);
  }

  kick() {
    if (!this.enabled || this.stopped || this.loop || !this.sender.available) {
      return;
    }
    this.loop = this.run()
      .catch((error: unknown) =>
        this.logger.error(
          `File push interrompue : ${String((error as Error)?.message ?? error).slice(0, 200)}`,
        ),
      )
      .finally(() => {
        this.loop = null;
      });
  }

  async idle() {
    while (this.loop) await this.loop;
  }

  private async run() {
    while (!this.stopped) {
      // Notifications automatiques (publications, lives) : créent des campagnes déjà figées
      await this.auto.scan();
      // Accompagnement (populaire, témoignages) : au plus une passe toutes les 5 min
      await this.companion.scan();
      await this.promoteScheduled();
      await this.materializeNext();
      const worked = await this.sendBatch();
      if (!worked && !(await this.hasQueued())) return;
    }
  }

  private async hasQueued() {
    return (
      (await this.prisma.pushCampaign.count({ where: { status: 'QUEUED' } })) >
      0
    );
  }

  private async promoteScheduled() {
    await this.prisma.pushCampaign.updateMany({
      where: { status: 'SCHEDULED', scheduledAt: { lte: new Date() } },
      data: { status: 'QUEUED' },
    });
  }

  /** Fige les appareils de la prochaine campagne due (une seule instance y parvient). */
  private async materializeNext() {
    const next = await this.prisma.pushCampaign.findFirst({
      where: { status: 'QUEUED' },
      orderBy: { createdAt: 'asc' },
    });
    if (!next) return;
    const claimed = await this.prisma.pushCampaign.updateMany({
      where: { id: next.id, status: 'QUEUED' },
      data: { status: 'SENDING', startedAt: new Date() },
    });
    if (claimed.count === 0) return;
    const audience = next.filters as unknown as PushAudience;
    const where = await this.audience.where(audience, { lang: next.lang });
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.pushDevice.findMany({
        where,
        orderBy: { id: 'asc' },
        take: MATERIALIZE_PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, token: true, userId: true },
      });
      if (page.length === 0) break;
      await this.prisma.pushDelivery.createMany({
        data: page.map((d) => ({
          campaignId: next.id,
          userId: d.userId,
          token: d.token,
        })),
        skipDuplicates: true,
      });
      cursor = page[page.length - 1].id;
    }
    const [devices, recipients] = await Promise.all([
      this.prisma.pushDelivery.count({ where: { campaignId: next.id } }),
      this.prisma.pushDelivery
        .findMany({
          where: { campaignId: next.id },
          distinct: ['userId'],
          select: { userId: true },
        })
        .then((r) => r.length),
    ]);
    await this.prisma.pushCampaign.update({
      where: { id: next.id },
      data: {
        materializedAt: new Date(),
        deviceCount: devices,
        recipientCount: recipients,
      },
    });
    await this.finishIfDone(next.id);
  }

  /** Prend un lot d'appareils en attente et l'envoie. Renvoie false s'il n'y avait rien. */
  private async sendBatch(): Promise<boolean> {
    const size = this.config.get('PUSH_BATCH_SIZE', { infer: true });
    const claimed = await this.prisma.$queryRaw<
      {
        id: string;
        campaign_id: string;
        token: string;
        user_id: string;
        locale: string | null;
      }[]
    >(Prisma.sql`
      UPDATE push_deliveries
      SET status = 'SENDING', claimed_at = now(), attempts = attempts + 1
      WHERE id IN (
        SELECT d.id FROM push_deliveries d
        JOIN push_campaigns c ON c.id = d.campaign_id
        WHERE d.status = 'PENDING' AND c.status = 'SENDING'
        ORDER BY c.created_at, d.created_at, d.id
        FOR UPDATE OF d SKIP LOCKED
        LIMIT ${size}
      )
      RETURNING id::text AS id, campaign_id::text AS campaign_id, token, user_id::text AS user_id, locale`);
    if (claimed.length === 0) return false;

    const campaignIds = [...new Set(claimed.map((c) => c.campaign_id))];
    const campaigns = new Map(
      (
        await this.prisma.pushCampaign.findMany({
          where: { id: { in: campaignIds } },
        })
      ).map((c) => [c.id, c]),
    );
    const users = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: [...new Set(claimed.map((c) => c.user_id))] } },
          select: { id: true, firstName: true, lastName: true },
        })
      ).map((u) => [u.id, u]),
    );

    const sent: string[] = [];
    const invalidTokens: string[] = [];
    const retry: string[] = [];
    const failed: { id: string; error: string }[] = [];
    const perCampaign = new Map<string, { sent: number; failed: number }>();
    const bump = (id: string, key: 'sent' | 'failed') => {
      const s = perCampaign.get(id) ?? { sent: 0, failed: 0 };
      s[key]++;
      perCampaign.set(id, s);
    };

    const attemptsRows = await this.prisma.pushDelivery.findMany({
      where: { id: { in: claimed.map((c) => c.id) } },
      select: { id: true, attempts: true },
    });
    const attempts = new Map(attemptsRows.map((r) => [r.id, r.attempts]));

    let index = 0;
    const work = async () => {
      while (index < claimed.length) {
        const row = claimed[index++];
        const campaign = campaigns.get(row.campaign_id)!;
        const person = users.get(row.user_id) ?? {};
        // Automatiques : texte anglais pour les appareils réglés en « en »
        const english =
          row.locale === 'en' && campaign.titleEn && campaign.bodyEn;
        const result = await this.sender.send({
          token: row.token,
          title: personalize(
            english ? campaign.titleEn! : campaign.title,
            person,
          ),
          body: personalize(english ? campaign.bodyEn! : campaign.body, person),
          ...(campaign.imageUrl ? { imageUrl: campaign.imageUrl } : {}),
          data: pushData(
            campaign.id,
            campaign.route,
            campaign.dataType ?? 'campaign',
          ),
        });
        if (result.ok) {
          sent.push(row.id);
          bump(campaign.id, 'sent');
        } else if (result.invalidToken) {
          invalidTokens.push(row.token);
          failed.push({ id: row.id, error: 'TOKEN_INVALIDE' });
          bump(campaign.id, 'failed');
        } else if (
          result.retryable &&
          (attempts.get(row.id) ?? 1) < PUSH_MAX_ATTEMPTS
        ) {
          retry.push(row.id);
        } else {
          failed.push({ id: row.id, error: result.error.slice(0, 300) });
          bump(campaign.id, 'failed');
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, claimed.length) }, work),
    );

    if (sent.length) {
      await this.prisma.pushDelivery.updateMany({
        where: { id: { in: sent } },
        data: { status: 'SENT', sentAt: new Date(), error: null },
      });
    }
    if (retry.length) {
      await this.prisma.pushDelivery.updateMany({
        where: { id: { in: retry } },
        data: { status: 'PENDING' },
      });
    }
    for (const f of failed) {
      await this.prisma.pushDelivery.update({
        where: { id: f.id },
        data: { status: 'FAILED', error: f.error },
      });
    }
    if (invalidTokens.length) {
      // Jetons que FCM déclare invalides : purgés pour ne plus jamais être sollicités
      await this.prisma.pushDevice.deleteMany({
        where: { token: { in: invalidTokens } },
      });
    }
    for (const [id, counts] of perCampaign) {
      await this.prisma.pushCampaign.update({
        where: { id },
        data: {
          sentCount: { increment: counts.sent },
          failedCount: { increment: counts.failed },
        },
      });
    }
    for (const id of campaignIds) await this.finishIfDone(id);
    return true;
  }

  private async finishIfDone(campaignId: string) {
    const open = await this.prisma.pushDelivery.count({
      where: { campaignId, status: { in: ['PENDING', 'SENDING'] } },
    });
    if (open === 0) {
      await this.prisma.pushCampaign.updateMany({
        where: {
          id: campaignId,
          status: 'SENDING',
          materializedAt: { not: null },
        },
        data: { status: 'DONE', finishedAt: new Date() },
      });
    }
  }
}

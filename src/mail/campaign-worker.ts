import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAppLanguage } from '../common/i18n/language';
import { Env } from '../config/env.validation';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { maskCodes } from '../sms/sms.types';
import { MailService } from './mail.service';
import { renderInformation } from './templates';

/** Tentatives par destinataire avant de le déclarer en échec. */
export const CAMPAIGN_MAX_ATTEMPTS = 2;

/**
 * File des campagnes d'e-mails d'information (Super Admin). Les destinataires sont enregistrés
 * en base (PENDING) ; une boucle de fond les envoie un par un, à débit limité
 * (MAIL_CAMPAIGN_INTERVAL_MS, 2 s par défaut) pour respecter les limites du SMTP. La requête
 * HTTP ne bloque jamais, et une campagne interrompue (redémarrage) reprend d'elle-même.
 */
@Injectable()
export class CampaignWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger('Campagnes');
  private loop: Promise<void> | null = null;
  private stopped = false;
  private wake: (() => void) | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get enabled(): boolean {
    return this.config.get('MAIL_CAMPAIGN_WORKER', { infer: true });
  }

  async onApplicationBootstrap() {
    if (!this.enabled) return;
    // Envois interrompus par un arrêt du serveur : remis en file
    await this.prisma.mailCampaignRecipient.updateMany({
      where: { status: 'SENDING' },
      data: { status: 'PENDING' },
    });
    this.kick();
  }

  async beforeApplicationShutdown() {
    this.stopped = true;
    this.wake?.();
    await this.loop?.catch(() => undefined);
  }

  /** Démarre l'envoi en arrière-plan s'il n'est pas déjà en cours. */
  kick() {
    if (!this.enabled || this.stopped || this.loop) return;
    this.loop = this.run()
      .catch((error: unknown) =>
        this.logger.error(
          `File interrompue : ${maskCodes(error instanceof Error ? error.message : String(error))}`,
        ),
      )
      .finally(() => {
        this.loop = null;
      });
  }

  /** Attend la fin de l'envoi en cours (tests, arrêt propre). */
  async idle() {
    while (this.loop) await this.loop;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private async run() {
    while (!this.stopped) {
      const claimed = await this.claim();
      if (!claimed) return;
      await this.deliver(claimed);
      const interval = this.config.get('MAIL_CAMPAIGN_INTERVAL_MS', {
        infer: true,
      });
      await this.sleep(interval);
    }
  }

  /** Prend le prochain destinataire en attente (verrou : deux instances ne prennent jamais le même). */
  private async claim(): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE mail_campaign_recipients
      SET status = 'SENDING', claimed_at = now(), attempts = attempts + 1
      WHERE id = (
        SELECT r.id FROM mail_campaign_recipients r
        JOIN mail_campaigns c ON c.id = r.campaign_id
        WHERE r.status = 'PENDING'
        ORDER BY c.created_at, r.created_at, r.id
        FOR UPDATE OF r SKIP LOCKED
        LIMIT 1
      )
      RETURNING id::text AS id`);
    return rows[0]?.id ?? null;
  }

  private async deliver(recipientId: string) {
    const recipient = await this.prisma.mailCampaignRecipient.findUniqueOrThrow(
      { where: { id: recipientId }, include: { campaign: true } },
    );
    const { campaign } = recipient;
    if (campaign.status === 'QUEUED') {
      await this.prisma.mailCampaign.update({
        where: { id: campaign.id },
        data: { status: 'SENDING', startedAt: new Date() },
      });
    }
    const lang = isAppLanguage(recipient.locale) ? recipient.locale : 'fr';
    try {
      const rendered = renderInformation({
        lang,
        subject: campaign.subject,
        bodyMarkdown: campaign.body,
      });
      await this.mail.sendNow({
        to: recipient.email,
        ...rendered,
        ...(campaign.replyTo ? { replyTo: campaign.replyTo } : {}),
      });
      await this.prisma.mailCampaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'SENT', sentAt: new Date(), error: null },
      });
      await this.prisma.mailCampaign.update({
        where: { id: campaign.id },
        data: { sentCount: { increment: 1 } },
      });
    } catch (error) {
      const reason = maskCodes(
        error instanceof Error ? error.message : String(error),
      ).slice(0, 300);
      if (recipient.attempts < CAMPAIGN_MAX_ATTEMPTS) {
        await this.prisma.mailCampaignRecipient.update({
          where: { id: recipient.id },
          data: { status: 'PENDING', error: reason },
        });
      } else {
        await this.prisma.mailCampaignRecipient.update({
          where: { id: recipient.id },
          data: { status: 'FAILED', error: reason },
        });
        await this.prisma.mailCampaign.update({
          where: { id: campaign.id },
          data: { failedCount: { increment: 1 } },
        });
      }
    }
    await this.finishIfDone(campaign.id);
  }

  private async finishIfDone(campaignId: string) {
    const open = await this.prisma.mailCampaignRecipient.count({
      where: { campaignId, status: { in: ['PENDING', 'SENDING'] } },
    });
    if (open === 0) {
      await this.prisma.mailCampaign.updateMany({
        where: { id: campaignId, status: { not: 'DONE' } },
        data: { status: 'DONE', finishedAt: new Date() },
      });
    }
  }
}

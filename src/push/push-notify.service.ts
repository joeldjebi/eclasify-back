import { Injectable, Logger } from '@nestjs/common';
import { PushCampaignKind } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushWorker } from './push-worker';

export interface DirectPush {
  title: string;
  body: string;
  titleEn: string;
  bodyEn: string;
  /** Lien d'ouverture interne (eclesify://app/…) */
  route: string;
  /** Type transmis à l'app (valeur courte, ex : order) */
  dataType: string;
}

/**
 * Notification ciblée vers quelques fidèles (ex : commande boutique), sans passer par la console.
 * Elle crée une campagne TRANSACTIONAL déjà figée (invisible dans la liste du Super Admin) dont les
 * envois sont remis à FCM par le PushWorker existant (mêmes jetons, purge, nouvelles tentatives).
 * N'échoue jamais : une notification manquée ne doit pas bloquer un paiement.
 */
@Injectable()
export class PushNotifyService {
  private readonly logger = new Logger('PushNotify');

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: PushWorker,
  ) {}

  async notifyUsers(userIds: string[], push: DirectPush): Promise<void> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return;
    try {
      const devices = await this.prisma.pushDevice.findMany({
        where: { userId: { in: ids } },
        select: { userId: true, token: true, locale: true },
      });
      if (devices.length === 0) return;
      const campaign = await this.prisma.pushCampaign.create({
        data: {
          kind: PushCampaignKind.TRANSACTIONAL,
          title: push.title.slice(0, 100),
          body: push.body.slice(0, 500),
          titleEn: push.titleEn.slice(0, 100),
          bodyEn: push.bodyEn.slice(0, 500),
          route: push.route,
          dataType: push.dataType,
          filters: { mode: 'direct', type: push.dataType },
          status: 'SENDING',
          startedAt: new Date(),
          materializedAt: new Date(),
          deviceCount: devices.length,
          recipientCount: ids.length,
        },
      });
      await this.prisma.pushDelivery.createMany({
        data: devices.map((d) => ({
          campaignId: campaign.id,
          userId: d.userId,
          token: d.token,
          locale: d.locale,
        })),
        skipDuplicates: true,
      });
      this.worker.kick();
    } catch (error) {
      this.logger.warn(`Notification non créée : ${String(error)}`);
    }
  }
}

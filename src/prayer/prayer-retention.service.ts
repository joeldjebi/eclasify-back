import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import { Prisma, TestimonyStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TestimonyMediaService } from '../testimonies/testimony-media.service';
import {
  PRAYER_CLEANUP_INTERVAL_MS,
  PRAYER_DAILY_WINDOW_MS,
  PRAYER_RETENTION_STATUSES,
  retentionCutoff,
} from './prayer-rules';

/**
 * Conservation : une demande PRAYED, ANSWERED ou CLOSED est supprimée 6 mois après sa dernière
 * activité. @nestjs/schedule n'est pas installé : le nettoyage tourne au démarrage puis toutes
 * les 24 h (setInterval, comme la tâche des lives). L'opération est idempotente : un redémarrage
 * ou plusieurs instances ne causent aucun dégât.
 */
@Injectable()
export class PrayerRetentionService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PrayerRetentionService.name);
  private timer?: NodeJS.Timeout;
  private startup?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly media: TestimonyMediaService,
  ) {}

  onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appel direct de cleanup)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    this.startup = setTimeout(() => void this.run(), 30_000);
    this.startup.unref();
    this.timer = setInterval(() => void this.run(), PRAYER_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.startup) clearTimeout(this.startup);
    if (this.timer) clearInterval(this.timer);
  }

  private async run() {
    try {
      const n = await this.cleanup();
      if (n > 0) this.logger.log(`${n} demande(s) de prière supprimée(s).`);
    } catch (error) {
      this.logger.warn(`Nettoyage des prières reporté : ${String(error)}`);
    }
  }

  /** Supprime les demandes terminées de plus de 6 mois ; renvoie leur nombre. */
  async cleanup(now = new Date()): Promise<number> {
    const where = {
      status: { in: PRAYER_RETENTION_STATUSES },
      lastActivityAt: { lt: retentionCutoff(now) },
    };
    // Les engagements encore actifs se terminent (EXPIRED, sans notification) ; leur historique
    // est conservé quand la demande disparaît
    await this.prisma.intercessorCommitment.updateMany({
      where: { status: 'ACTIVE', request: { is: where } },
      data: { status: 'COMPLETED', endedAt: now, endReason: 'EXPIRED' },
    });
    // Les publications sans église disparaissent avec leur demande (sinon elles resteraient sans lien)
    await this.prisma.prayerWallPost.deleteMany({
      where: { organizationId: null, request: { is: where } },
    });
    const { count } = await this.prisma.prayerRequest.deleteMany({ where });
    // Le témoignage approuvé et public survit à la demande (request_id NULL) ; tout autre
    // témoignage orphelin (privé, en attente, refusé) n'a plus de raison d'être
    const orphans: Prisma.PrayerTestimonyWhereInput = {
      requestId: null,
      NOT: { publicConsent: true, status: TestimonyStatus.APPROVED },
    };
    const orphanMedia = await this.prisma.prayerTestimony.findMany({
      where: { ...orphans, mediaId: { not: null } },
      select: { mediaId: true },
    });
    await this.prisma.prayerTestimony.deleteMany({ where: orphans });
    // Leurs notes vocales et vidéos partent aussi (ligne et stockage)
    for (const t of orphanMedia) await this.media.discard(t.mediaId);
    // Événements de quota : inutiles au-delà de la fenêtre de 24 h
    await this.prisma.prayerQuotaEvent.deleteMany({
      where: {
        createdAt: { lt: new Date(now.getTime() - PRAYER_DAILY_WINDOW_MS) },
      },
    });
    return count;
  }
}

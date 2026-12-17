import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { Env, NodeEnv } from '../config/env.validation';
import { PaymentStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { releaseExpiredReservations } from '../shop/order-settlement';

const INTERVAL_MS = 10 * 60_000;

/** Les paiements restés en attente trop longtemps passent en EXPIRED (tâche toutes les 10 minutes). */
@Injectable()
export class PaymentExpiryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PaymentExpiryService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appel direct de expireStale)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    this.timer = setInterval(() => void this.run(), INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async run() {
    try {
      await this.expireStale();
    } catch (error) {
      this.logger.warn(`Expiration des paiements reportée : ${String(error)}`);
    }
  }

  /** Passe en EXPIRED les paiements INITIATED/PENDING plus anciens que le délai ; renvoie leur nombre.
   * Libère aussi le stock des commandes boutique dont la réservation (30 min) est dépassée. */
  async expireStale(now = new Date()): Promise<number> {
    const released = await releaseExpiredReservations(this.prisma, now);
    if (released > 0) {
      this.logger.log(`${released} réservation(s) boutique libérée(s).`);
      await this.audit.log({
        action: 'shop.reservations.released',
        entityType: 'Order',
        data: { count: released },
      });
    }
    const ttl = this.config.get('FINEOPAY_PENDING_TTL_MINUTES', {
      infer: true,
    });
    const { count } = await this.prisma.payment.updateMany({
      where: {
        status: { in: [PaymentStatus.INITIATED, PaymentStatus.PENDING] },
        createdAt: { lt: new Date(now.getTime() - ttl * 60_000) },
      },
      data: { status: PaymentStatus.EXPIRED, failureReason: 'expired' },
    });
    if (count > 0) {
      this.logger.log(`${count} paiement(s) expiré(s).`);
      await this.audit.log({
        action: 'payment.expired',
        entityType: 'Payment',
        data: { count },
      });
    }
    return count;
  }
}

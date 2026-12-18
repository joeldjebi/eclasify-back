import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import { PaymentProvider as ProviderCode } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CallbackResult,
  PaymentCallbackService,
} from '../payment-callback.service';
import {
  parsePspNotification,
  PspNotification,
  sanitizePspNotification,
} from './fineopay-psp.adapter';
import { FineoPayPspProvider } from './fineopay-psp.provider';
import { NotificationRequest } from './payment-provider';

export const PSP_WEBHOOK_PROVIDER = 'FINEOPAY_PSP';

/**
 * Webhook FineoPay PSP : signature vérifiée, puis état REVÉRIFIÉ chez FineoPay
 * (`GET /payments/{transactionId}/status` : statut, montant, devise, merchantReference) avant de
 * terminer le paiement. Une notification n'est jamais crue seule. Idempotent.
 */
@Injectable()
export class PspWebhookService {
  private readonly logger = new Logger('FineoPayPspWebhook');

  constructor(
    private readonly prisma: PrismaService,
    private readonly psp: FineoPayPspProvider,
    private readonly callback: PaymentCallbackService,
    private readonly audit: AuditService,
  ) {}

  async handle(req: NotificationRequest): Promise<CallbackResult> {
    if (!this.psp.isWebhookConfigured()) {
      throw new HttpException(
        'Webhook non configuré.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!this.psp.authenticateNotification(req)) {
      this.logger.warn('Webhook refusé : signature absente ou invalide.');
      throw new UnauthorizedException('Notification non autorisée.');
    }
    const n = parsePspNotification(req.body);
    if (!n.reference && !n.providerReference) {
      throw new BadRequestException('Notification invalide.');
    }
    const payment =
      (n.reference
        ? await this.prisma.payment.findUnique({
            where: { reference: n.reference },
          })
        : null) ??
      (n.providerReference
        ? await this.prisma.payment.findUnique({
            where: { providerReference: n.providerReference },
          })
        : null);
    // Un paiement se termine avec l'agrégateur qui l'a créé
    if (!payment || payment.provider !== ProviderCode.FINEOPAY_PSP) {
      throw new NotFoundException('Paiement introuvable.');
    }
    if (n.status === 'UNKNOWN' || n.status === 'PENDING') {
      return { received: true, ignored: true, status: payment.status };
    }
    const mismatch = this.callback.mismatch(payment, n);
    if (mismatch) {
      await this.audit.log({
        action: 'payment.callback.mismatch',
        entityType: 'Payment',
        entityId: payment.id,
        data: {
          reference: payment.reference,
          provider: 'FINEOPAY_PSP',
          ...mismatch,
        },
      });
      this.logger.warn(`Webhook incohérent (${payment.reference}).`);
      throw new BadRequestException('Montant incohérent.');
    }

    const eventId = createHash('sha256')
      .update(
        [
          payment.reference,
          n.event ?? n.status,
          n.providerReference ?? '',
          n.amount ?? '',
        ].join('|'),
      )
      .digest('hex')
      .slice(0, 48);
    const recorded = await this.callback.recordEvent(
      PSP_WEBHOOK_PROVIDER,
      eventId,
      sanitizePspNotification(n),
    );
    if (recorded.duplicate) {
      return { received: true, duplicate: true, status: payment.status };
    }
    const eventDbId = recorded.id;

    const notConfirmed = async (why: string, extra: object = {}) => {
      await this.audit.log({
        action: 'payment.callback.not_confirmed',
        entityType: 'Payment',
        entityId: payment.id,
        data: {
          reference: payment.reference,
          provider: 'FINEOPAY_PSP',
          why,
          ...extra,
        },
      });
      await this.prisma.paymentWebhookEvent.update({
        where: { id: eventDbId },
        data: { processedAt: new Date(), error: `not_confirmed:${why}` },
      });
      this.logger.warn(`Webhook non confirmé (${payment.reference}) : ${why}.`);
      return { received: true as const, ignored: true, status: payment.status };
    };

    const transactionId = n.providerReference ?? payment.providerReference;
    if (!transactionId) return notConfirmed('sans_transaction');
    if (
      payment.providerReference &&
      payment.providerReference !== transactionId
    ) {
      return notConfirmed('transaction_differente');
    }
    let check: PspNotification | null;
    try {
      check = await this.psp.fetchStatus(transactionId);
    } catch {
      check = null;
    }
    if (!check) {
      // FineoPay injoignable : erreur temporaire, FineoPay renverra le webhook (l'événement reste ouvert)
      throw new HttpException(
        'Vérification momentanément impossible.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (check.status !== n.status) {
      return notConfirmed('statut', { providerStatus: check.status });
    }
    if (check.reference && check.reference !== payment.reference) {
      return notConfirmed('reference');
    }
    if (check.providerReference && check.providerReference !== transactionId) {
      return notConfirmed('transaction_differente');
    }
    if (n.status === 'SUCCEEDED') {
      if (
        check.amount === undefined ||
        this.callback.mismatch(payment, check)
      ) {
        return notConfirmed('montant', { received: check.amount ?? null });
      }
    } else if (
      check.amount !== undefined &&
      this.callback.mismatch(payment, check)
    ) {
      return notConfirmed('montant', { received: check.amount });
    }
    return this.callback.settle(
      payment,
      { ...check, providerReference: transactionId },
      {
        verifiedFee: check.providerFee ?? n.providerFee,
        verifiedWithProvider: true,
        eventDbId,
        source: 'fineopay_psp_webhook',
        sanitize: (x) => sanitizePspNotification(x),
      },
    );
  }
}

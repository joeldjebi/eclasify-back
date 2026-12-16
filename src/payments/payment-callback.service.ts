import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuditService } from '../common/audit/audit.service';
import { MailService } from '../mail/mail.service';
import {
  LedgerEntryType,
  Prisma,
  PaymentStatus,
  WalletOwnerType,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ParsedNotification,
  parseNotification,
  sanitizeNotification,
} from './fineopay.adapter';
import { FineoPayClient } from './fineopay.client';
import { renderSeedReceipt } from '../mail/templates';
import { isAppLanguage } from '../common/i18n/language';
import { formatMoney, newReceiptNumber } from './seed-rules';

export interface CallbackResult {
  received: true;
  status?: PaymentStatus;
  duplicate?: boolean;
  ignored?: boolean;
}

/** Statuts dont un paiement peut passer à SUCCEEDED (jamais depuis SUCCEEDED ni REFUNDED). */
const CAN_SUCCEED: PaymentStatus[] = [
  PaymentStatus.INITIATED,
  PaymentStatus.PENDING,
  PaymentStatus.EXPIRED,
  PaymentStatus.FAILED,
];
const CAN_FAIL: PaymentStatus[] = [
  PaymentStatus.INITIATED,
  PaymentStatus.PENDING,
];

@Injectable()
export class PaymentCallbackService {
  private readonly logger = new Logger(PaymentCallbackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fineopay: FineoPayClient,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  /** Traite une notification déjà authentifiée (jeton vérifié par le contrôleur). */
  async handle(body: unknown): Promise<CallbackResult> {
    const n = parseNotification(body);
    if (!n.reference && !n.linkCode) {
      throw new BadRequestException('Notification invalide.');
    }
    // Notre référence (syncRef) d'abord ; à défaut, le code du lien FineoPay enregistré à la création
    const payment =
      (n.reference
        ? await this.prisma.payment.findUnique({
            where: { reference: n.reference },
          })
        : null) ??
      (n.linkCode
        ? await this.prisma.payment.findFirst({
            where: { providerReference: n.linkCode },
          })
        : null);
    if (!payment) throw new NotFoundException('Paiement introuvable.');

    if (n.status === 'UNKNOWN' || n.status === 'PENDING') {
      return { received: true, ignored: true, status: payment.status };
    }

    // Cohérence : montant et devise annoncés = ceux que nous avons enregistrés
    const mismatch = this.mismatch(payment, n);
    if (mismatch) {
      await this.audit.log({
        action: 'payment.callback.mismatch',
        entityType: 'Payment',
        entityId: payment.id,
        data: { reference: payment.reference, ...mismatch },
      });
      this.logger.warn(`Notification incohérente (${payment.reference}).`);
      throw new BadRequestException('Montant incohérent.');
    }

    // Idempotence : une notification identique n'est traitée qu'une fois
    const eventId = createHash('sha256')
      .update(
        [
          payment.reference,
          n.status,
          n.providerReference ?? '',
          n.amount ?? '',
        ].join('|'),
      )
      .digest('hex')
      .slice(0, 48);
    let eventDbId: string;
    try {
      const created = await this.prisma.paymentWebhookEvent.create({
        data: {
          eventId,
          payload: sanitizeNotification(n) as Prisma.InputJsonValue,
        },
      });
      eventDbId = created.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.paymentWebhookEvent.findUnique({
          where: { provider_eventId: { provider: 'FINEOPAY', eventId } },
        });
        if (existing?.processedAt) {
          return { received: true, duplicate: true, status: payment.status };
        }
        eventDbId = existing!.id;
      } else {
        throw error;
      }
    }

    // FineoPay n'authentifie pas ses notifications : un succès n'est retenu qu'après lecture de la
    // transaction chez FineoPay (avec notre clé) : payée, encaissement, même montant, et payée sur
    // NOTRE lien (son adresse de retour contient l'identifiant du paiement).
    let verifiedWithProvider = false;
    if (n.status === 'SUCCEEDED') {
      const notConfirmed = async (why: string, extra: object = {}) => {
        await this.audit.log({
          action: 'payment.callback.not_confirmed',
          entityType: 'Payment',
          entityId: payment.id,
          data: { reference: payment.reference, why, ...extra },
        });
        await this.prisma.paymentWebhookEvent.update({
          where: { id: eventDbId },
          data: { processedAt: new Date(), error: `not_confirmed:${why}` },
        });
        this.logger.warn(
          `Notification non confirmée (${payment.reference}) : ${why}.`,
        );
        return {
          received: true as const,
          ignored: true,
          status: payment.status,
        };
      };
      if (!n.providerReference) return notConfirmed('sans_transaction');
      const check = await this.reverify(n.providerReference).catch(() => null);
      if (!check) {
        // FineoPay injoignable : erreur temporaire, FineoPay renverra la notification
        throw new HttpException(
          'Vérification momentanément impossible.',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      const returnPath = `/semer/retour/${payment.id}`;
      if (check.status !== 'SUCCEEDED') {
        return notConfirmed('statut', { providerStatus: check.status });
      }
      if (check.direction && check.direction !== 'cashin') {
        return notConfirmed('sens', { direction: check.direction });
      }
      if (check.amount === undefined || this.mismatch(payment, check)) {
        return notConfirmed('montant', { received: check.amount ?? null });
      }
      if (!check.redirectUrl?.includes(returnPath)) {
        return notConfirmed('autre_lien');
      }
      const reused = await this.prisma.payment.findFirst({
        where: {
          providerReference: n.providerReference,
          id: { not: payment.id },
        },
        select: { id: true },
      });
      if (reused) return notConfirmed('transaction_deja_utilisee');
      verifiedWithProvider = true;
    }

    const result =
      n.status === 'SUCCEEDED'
        ? await this.succeed(payment.id, n)
        : await this.fail(payment.id, n);

    await this.prisma.paymentWebhookEvent.update({
      where: { id: eventDbId },
      data: { processedAt: new Date() },
    });
    if (result.changed) {
      await this.audit.log({
        action:
          n.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed',
        entityType: 'Payment',
        entityId: payment.id,
        data: {
          reference: payment.reference,
          amount: Number(payment.amount),
          currency: payment.currencyCode,
          source: 'fineopay_callback',
          amountVerified: n.amount !== undefined,
          verifiedWithProvider,
        },
      });
      if (n.status === 'SUCCEEDED') void this.sendReceipt(payment.id);
    }
    return {
      received: true,
      duplicate: !result.changed,
      status: result.status,
    };
  }

  private async reverify(reference: string): Promise<ParsedNotification> {
    return this.fineopay.fetchStatus(reference);
  }

  private mismatch(
    payment: { amount: Prisma.Decimal; currencyCode: string },
    n: ParsedNotification,
  ): Record<string, unknown> | null {
    if (n.amount !== undefined && n.amount !== Number(payment.amount)) {
      return { expected: Number(payment.amount), received: n.amount };
    }
    if (n.currency && n.currency !== payment.currencyCode) {
      return {
        expectedCurrency: payment.currencyCode,
        receivedCurrency: n.currency,
      };
    }
    return null;
  }

  /** PENDING → SUCCEEDED, reçu et écritures du registre dans une seule transaction. */
  private async succeed(paymentId: string, n: ParsedNotification) {
    return this.prisma.$transaction(async (tx) => {
      const providerReference = n.providerReference
        ? await this.freeProviderReference(tx, paymentId, n.providerReference)
        : undefined;
      const moved = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: CAN_SUCCEED } },
        data: {
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
          receiptNumber: newReceiptNumber(),
          failureReason: null,
          providerPayload: sanitizeNotification(n) as Prisma.InputJsonValue,
          ...(providerReference ? { providerReference } : {}),
        },
      });
      const p = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      if (moved.count === 0) return { changed: false, status: p.status };

      const amount = Number(p.amount);
      const commission = Number(p.commissionAmount ?? 0);
      const branchWallet = await tx.wallet.upsert({
        where: { branchId: p.branchId },
        update: {},
        create: {
          ownerType: WalletOwnerType.BRANCH,
          branchId: p.branchId,
          currencyCode: p.currencyCode,
        },
      });
      await tx.ledgerEntry.create({
        data: {
          walletId: branchWallet.id,
          type: LedgerEntryType.PAYMENT_RECEIVED,
          amount,
          paymentId: p.id,
          description: `Semence ${p.reference}`,
        },
      });
      if (commission > 0) {
        await tx.ledgerEntry.create({
          data: {
            walletId: branchWallet.id,
            type: LedgerEntryType.PLATFORM_COMMISSION,
            amount: -commission,
            paymentId: p.id,
            description: `Commission ${p.reference}`,
          },
        });
        const platform =
          (await tx.wallet.findFirst({
            where: {
              ownerType: WalletOwnerType.PLATFORM,
              currencyCode: p.currencyCode,
            },
          })) ??
          (await tx.wallet.create({
            data: {
              ownerType: WalletOwnerType.PLATFORM,
              currencyCode: p.currencyCode,
            },
          }));
        await tx.ledgerEntry.create({
          data: {
            walletId: platform.id,
            type: LedgerEntryType.PLATFORM_COMMISSION,
            amount: commission,
            paymentId: p.id,
            description: `Commission ${p.reference}`,
          },
        });
      }
      return { changed: true, status: p.status };
    });
  }

  /** L'identifiant FineoPay est unique : ne l'écrit que s'il n'appartient pas à un autre paiement. */
  private async freeProviderReference(
    tx: Prisma.TransactionClient,
    paymentId: string,
    ref: string,
  ): Promise<string | undefined> {
    const other = await tx.payment.findUnique({
      where: { providerReference: ref },
      select: { id: true },
    });
    return other && other.id !== paymentId ? undefined : ref;
  }

  private async fail(paymentId: string, n: ParsedNotification) {
    const moved = await this.prisma.payment.updateMany({
      where: { id: paymentId, status: { in: CAN_FAIL } },
      data: {
        status: PaymentStatus.FAILED,
        failureReason: (n.rawStatus ?? 'failed').toLowerCase().slice(0, 60),
        providerPayload: sanitizeNotification(n) as Prisma.InputJsonValue,
      },
    });
    const p = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { status: true },
    });
    return { changed: moved.count > 0, status: p.status };
  }

  /** E-mail de reçu (si le fidèle a une adresse e-mail) ; n'échoue jamais le callback. */
  private async sendReceipt(paymentId: string): Promise<void> {
    try {
      const p = await this.prisma.payment.findUnique({
        where: { id: paymentId },
        include: {
          country: { select: { currencySymbol: true } },
          branch: {
            select: { name: true, organization: { select: { name: true } } },
          },
          teaching: { select: { title: true } },
          live: { select: { title: true } },
          payer: { select: { email: true, firstName: true, locale: true } },
        },
      });
      if (!p?.payer?.email || !p.receiptNumber) return;
      const lang = isAppLanguage(p.payer.locale) ? p.payer.locale : 'fr';
      const mail = renderSeedReceipt({
        lang,
        name: p.payer.firstName,
        number: p.receiptNumber,
        date: p.paidAt ?? new Date(),
        church: p.branch.organization.name,
        target:
          p.teaching?.title ?? p.live?.title ?? p.branch.organization.name,
        amount: formatMoney(Number(p.amount), p.country.currencySymbol),
      });
      this.mail.queue({ to: p.payer.email, ...mail }, 'seed-receipt');
    } catch (error) {
      this.logger.warn(`Reçu non envoyé : ${String(error)}`);
    }
  }
}

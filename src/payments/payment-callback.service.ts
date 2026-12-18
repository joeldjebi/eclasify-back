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
  PaymentType,
  ProviderFeesPaidBy,
  ServiceFeeBearer,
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
import { returnPathFor } from './return-path';
import {
  releaseOrderOfPayment,
  settleOrderPaid,
} from '../shop/order-settlement';
import { ShopNotifier } from '../shop/shop-notifier';
import { OfferingNotifier } from './offering-notifier';

export interface CallbackResult {
  received: true;
  status?: PaymentStatus;
  duplicate?: boolean;
  ignored?: boolean;
}

/** Libellé du registre par type de paiement. */
const PAYMENT_LABELS: Partial<Record<PaymentType, string>> = {
  [PaymentType.SEED]: 'Semence',
  [PaymentType.PURCHASE]: 'Achat',
  [PaymentType.TICKET]: 'Billet',
  [PaymentType.INTERCESSOR_OFFERING]: 'Offrande',
};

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
    private readonly shop?: ShopNotifier,
    private readonly offerings?: OfferingNotifier,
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
    const recorded = await this.recordEvent(
      'FINEOPAY',
      eventId,
      sanitizeNotification(n),
    );
    if (recorded.duplicate) {
      return { received: true, duplicate: true, status: payment.status };
    }
    const eventDbId = recorded.id;

    // FineoPay n'authentifie pas ses notifications : un succès n'est retenu qu'après lecture de la
    // transaction chez FineoPay (avec notre clé) : payée, encaissement, même montant, et payée sur
    // NOTRE lien (son adresse de retour contient l'identifiant du paiement).
    let verifiedWithProvider = false;
    let verifiedFee: number | undefined;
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
      // Adresse de retour propre au type de paiement (semence : /semer/retour/, boutique : /boutique/retour/)
      const returnPath = returnPathFor(payment.type, payment.id);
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
      verifiedFee = check.providerFee ?? n.providerFee;
    }

    return this.settle(payment, n, {
      verifiedFee,
      verifiedWithProvider,
      eventDbId,
      source: 'fineopay_callback',
    });
  }

  /**
   * Enregistre une notification une seule fois (idempotence, par agrégateur). `duplicate` vaut
   * vrai si elle a déjà été traitée ; sinon `id` est celui de l'enregistrement à clore par settle().
   */
  async recordEvent(
    provider: string,
    eventId: string,
    payload: object,
  ): Promise<{ duplicate: true } | { duplicate: false; id: string }> {
    try {
      const created = await this.prisma.paymentWebhookEvent.create({
        data: {
          provider,
          eventId,
          payload: payload,
        },
      });
      return { duplicate: false, id: created.id };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.paymentWebhookEvent.findUnique({
          where: { provider_eventId: { provider, eventId } },
        });
        if (existing?.processedAt) return { duplicate: true };
        return { duplicate: false, id: existing!.id };
      }
      throw error;
    }
  }

  /** Clôt une notification déjà authentifiée et vérifiée : succeed()/fail(), reçu, audit, boutique. */
  async settle(
    payment: {
      id: string;
      reference: string;
      type: PaymentType;
      amount: Prisma.Decimal;
      totalAmount?: Prisma.Decimal | null;
      currencyCode: string;
    },
    n: ParsedNotification,
    ctx: {
      verifiedFee?: number;
      verifiedWithProvider: boolean;
      eventDbId: string;
      source: string;
      sanitize?: (n: ParsedNotification) => object;
    },
  ): Promise<CallbackResult> {
    const result =
      n.status === 'SUCCEEDED'
        ? await this.succeed(payment.id, n, ctx.verifiedFee, ctx.sanitize)
        : await this.fail(payment.id, n, ctx.sanitize);

    await this.prisma.paymentWebhookEvent.update({
      where: { id: ctx.eventDbId },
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
          total: Number(payment.totalAmount ?? payment.amount),
          currency: payment.currencyCode,
          source: ctx.source,
          amountVerified: n.amount !== undefined,
          verifiedWithProvider: ctx.verifiedWithProvider,
        },
      });
      if (n.status === 'SUCCEEDED') void this.sendReceipt(payment.id);
      if (payment.type === PaymentType.PURCHASE && this.shop) {
        void this.shop.afterPayment(payment.id, n.status === 'SUCCEEDED');
      }
      if (
        payment.type === PaymentType.INTERCESSOR_OFFERING &&
        n.status === 'SUCCEEDED' &&
        this.offerings
      ) {
        void this.offerings.afterPayment(payment.id);
      }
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

  mismatch(
    payment: {
      amount: Prisma.Decimal;
      totalAmount?: Prisma.Decimal | null;
      currencyCode: string;
    },
    n: ParsedNotification,
  ): Record<string, unknown> | null {
    // Montant attendu = celui envoyé à FineoPay (total) ; ancien paiement : le prix
    const expected = Number(payment.totalAmount ?? payment.amount);
    if (n.amount !== undefined && n.amount !== expected) {
      return { expected, received: n.amount };
    }
    if (n.currency && n.currency !== payment.currencyCode) {
      return {
        expectedCurrency: payment.currencyCode,
        receivedCurrency: n.currency,
      };
    }
    return null;
  }

  /**
   * PENDING → SUCCEEDED, reçu et écritures du registre dans une seule transaction. Générique par
   * type de paiement (semence, achat, billet).
   *
   * Nouveau paiement (frais de service figés, `serviceFeeAmount` non NULL) :
   *  - branche : +prix PAYMENT_RECEIVED ; si le ministère paie les frais (ORGANIZATION), puis
   *    −FA PLATFORM_COMMISSION « Frais de service » (le net de la branche reste lisible : la somme
   *    des deux écritures = prix − FA, et le prix reçu reste visible) ;
   *  - plateforme (même devise) : +FA PLATFORM_COMMISSION. Le FA = FAF (FineoPay) + CE (Eclesify) :
   *    la part FineoPay n'est PAS séparée dans le registre tant que le sens de `fees` n'est pas
   *    confirmé ; le FAF estimé est conservé sur le paiement (providerFeeEstimate).
   * Paiement figé en mode PAYER (providerFeesPaidBy) : une seule écriture, +prix sur la branche.
   * Ancien paiement (commission) : +montant PAYMENT_RECEIVED, −commission sur la branche et
   * +commission sur la plateforme, comme avant.
   */
  async succeed(
    paymentId: string,
    n: ParsedNotification,
    providerFee?: number,
    sanitize: (n: ParsedNotification) => object = sanitizeNotification,
  ) {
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
          providerPayload: sanitize(n),
          ...(providerReference ? { providerReference } : {}),
          ...(providerFee !== undefined
            ? { providerFeeReported: providerFee }
            : {}),
        },
      });
      const p = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      if (moved.count === 0) return { changed: false, status: p.status };
      // Boutique : la commande passe PAID (code de retrait, stock confirmé) dans la MÊME transaction
      if (p.type === PaymentType.PURCHASE) {
        const settled = await settleOrderPaid(tx, p.id);
        if (settled?.oversold) {
          await tx.auditLog.create({
            data: {
              action: 'shop.order.oversold',
              entityType: 'Order',
              entityId: settled.orderId,
              data: { paymentId: p.id },
            },
          });
        }
      }

      const amount = Number(p.amount);
      const isNew =
        p.serviceFeeAmount !== null && p.serviceFeeAmount !== undefined;
      // Paiement figé en mode PAYER (le fidèle a payé les frais FineoPay) : aucune écriture de
      // frais, quel que soit le pays du moment. Un ancien paiement (mode NULL) reste traité comme avant.
      const noFee = p.providerFeesPaidBy === ProviderFeesPaidBy.PAYER;
      // Frais prélevés sur la branche (ancienne commission, ou frais de service pris en charge)
      const fee = noFee
        ? 0
        : isNew
          ? Number(p.serviceFeeAmount)
          : Number(p.commissionAmount ?? 0);
      const platformFee = fee; // la plateforme encaisse toujours le FA (ou l'ancienne commission)
      const branchFee = isNew
        ? p.feeBearer === ServiceFeeBearer.ORGANIZATION
          ? fee
          : 0
        : fee;
      const label = PAYMENT_LABELS[p.type] ?? 'Paiement';
      // Le bénéficiaire : le portefeuille de l'intercesseur (offrande) ou celui de la branche
      let beneficiaryWallet: { id: string };
      if (p.type === PaymentType.INTERCESSOR_OFFERING) {
        if (!p.intercessorId) {
          throw new Error(`Offrande sans intercesseur (${p.reference}).`);
        }
        beneficiaryWallet = await tx.wallet.upsert({
          where: { intercessorId: p.intercessorId },
          update: {},
          create: {
            ownerType: WalletOwnerType.INTERCESSOR,
            intercessorId: p.intercessorId,
            currencyCode: p.currencyCode,
          },
        });
      } else {
        if (!p.branchId) {
          throw new Error(`Paiement sans branche (${p.reference}).`);
        }
        beneficiaryWallet = await tx.wallet.upsert({
          where: { branchId: p.branchId },
          update: {},
          create: {
            ownerType: WalletOwnerType.BRANCH,
            branchId: p.branchId,
            currencyCode: p.currencyCode,
          },
        });
      }
      const branchWallet = beneficiaryWallet;
      await tx.ledgerEntry.create({
        data: {
          walletId: branchWallet.id,
          type: LedgerEntryType.PAYMENT_RECEIVED,
          amount,
          paymentId: p.id,
          description: `${label} ${p.reference}`,
        },
      });
      if (branchFee > 0) {
        await tx.ledgerEntry.create({
          data: {
            walletId: branchWallet.id,
            type: LedgerEntryType.PLATFORM_COMMISSION,
            amount: -branchFee,
            paymentId: p.id,
            description: `${isNew ? 'Frais de service' : 'Commission'} ${p.reference}`,
          },
        });
      }
      if (platformFee > 0) {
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
            amount: platformFee,
            paymentId: p.id,
            description: `${isNew ? 'Frais de service' : 'Commission'} ${p.reference}`,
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

  async fail(
    paymentId: string,
    n: ParsedNotification,
    sanitize: (n: ParsedNotification) => object = sanitizeNotification,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: CAN_FAIL } },
        data: {
          status: PaymentStatus.FAILED,
          failureReason: (n.rawStatus ?? 'failed').toLowerCase().slice(0, 60),
          providerPayload: sanitize(n),
        },
      });
      const p = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { status: true, type: true },
      });
      // Boutique : paiement échoué, la commande est annulée et le stock rendu (une seule fois)
      if (moved.count > 0 && p.type === PaymentType.PURCHASE) {
        await releaseOrderOfPayment(
          tx,
          paymentId,
          'CANCELLED',
          'payment_failed',
        );
      }
      return { changed: moved.count > 0, status: p.status };
    });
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
      // Pas de reçu e-mail pour une offrande (aucune église bénéficiaire)
      if (!p?.payer?.email || !p.receiptNumber || !p.branch) return;
      const lang = isAppLanguage(p.payer.locale) ? p.payer.locale : 'fr';
      const mail = renderSeedReceipt({
        lang,
        name: p.payer.firstName,
        number: p.receiptNumber,
        date: p.paidAt ?? new Date(),
        church: p.branch.organization.name,
        target:
          p.teaching?.title ?? p.live?.title ?? p.branch.organization.name,
        amount: formatMoney(
          Number(p.totalAmount ?? p.amount),
          p.country.currencySymbol,
        ),
      });
      this.mail.queue({ to: p.payer.email, ...mail }, 'seed-receipt');
    } catch (error) {
      this.logger.warn(`Reçu non envoyé : ${String(error)}`);
    }
  }
}

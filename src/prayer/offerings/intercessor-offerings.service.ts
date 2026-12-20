import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Env } from '../../config/env.validation';
import {
  PaymentProvider as ProviderCode,
  PaymentStatus,
  PaymentType,
  Prisma,
} from '../../generated/prisma/client';
import {
  CHANNEL_UNAVAILABLE,
  checkoutFailure,
  resolveCheckout,
} from '../../payments/providers/checkout';
import { ChannelType } from '../../payments/providers/payment-provider';
import { PaymentProviderRegistry } from '../../payments/providers/payment-provider.registry';
import { formatMoney, newReference } from '../../payments/seed-rules';
import { ServiceFeeService } from '../../payments/service-fee.service';
import { StorageService } from '../../storage/storage.service';
import { profilePhotoSelect, profilePhotoUrl } from '../../users/user-avatar';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateOfferingDto,
  OfferingListQueryDto,
  OfferingQuoteQueryDto,
} from './dto/offerings.dto';
import { OFFERING_BLOCK_MESSAGES, offeringBlock } from './offering-rules';

const OFFERING_INCLUDE = {
  country: { select: { currencySymbol: true } },
  intercessor: {
    select: { id: true, displayName: true, ...profilePhotoSelect },
  },
} satisfies Prisma.PaymentInclude;

type OfferingRow = Prisma.PaymentGetPayload<{
  include: typeof OFFERING_INCLUDE;
}>;

/**
 * Vue d'une offrande pour le fidèle (aucune donnée du prestataire de paiement).
 * [photoUrl] : selfie de l'intercesseur, lien temporaire calculé par l'appelant.
 */
export function presentOffering(
  p: OfferingRow,
  photoUrl: string | null = null,
) {
  const amount = Number(p.amount);
  const pending = p.status === 'PENDING' || p.status === 'INITIATED';
  return {
    id: p.id,
    reference: p.reference,
    status: p.status,
    /** Montant reçu par l'intercesseur (hors frais de service) */
    amount,
    serviceFee: Number(p.serviceFeeAmount ?? 0),
    serviceFeeRate: p.serviceFeeRate === null ? null : Number(p.serviceFeeRate),
    /** Montant payé par le fidèle (= montant envoyé à l'agrégateur) */
    total: p.totalAmount === null ? amount : Number(p.totalAmount),
    feeBearer: p.feeBearer,
    providerFeesPaidByPayer: p.providerFeesPaidBy === 'PAYER',
    currencyCode: p.currencyCode,
    currencySymbol: p.country.currencySymbol,
    message: p.message,
    anonymous: p.anonymous,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
    expiresAt: p.expiresAt,
    receiptNumber: p.receiptNumber,
    paymentUrl: pending ? p.checkoutUrl : null,
    provider: p.provider,
    channel: p.channel,
    validationData: pending
      ? ((p.validationData as { method: string; data: string }[] | null) ??
        null)
      : null,
    intercessor: p.intercessor
      ? {
          id: p.intercessor.id,
          displayName: p.intercessor.displayName,
          photoUrl,
        }
      : null,
    prayerRequestId: p.prayerRequestId,
  };
}

/** Côté fidèle : offrandes à un intercesseur ayant prié pour une demande exaucée et témoignée. */
@Injectable()
export class IntercessorOfferingsService {
  private readonly logger = new Logger(IntercessorOfferingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly fees: ServiceFeeService,
    private readonly registry: PaymentProviderRegistry,
    private readonly storage: StorageService,
  ) {}

  /** Vue d'une offrande, avec le selfie de l'intercesseur. */
  private async view(row: OfferingRow) {
    return presentOffering(
      row,
      row.intercessor
        ? await profilePhotoUrl(this.storage, row.intercessor)
        : null,
    );
  }

  /**
   * Charge la demande du fidèle (404 si elle n'est pas la sienne) et l'intercesseur, puis applique
   * les règles d'éligibilité (403 avec le motif sinon).
   */
  private async eligible(
    userId: string,
    requestId: string,
    intercessorId: string,
  ) {
    const request = await this.prisma.prayerRequest.findFirst({
      where: { id: requestId, userId },
      select: {
        id: true,
        status: true,
        testimony: { select: { id: true } },
      },
    });
    if (!request) throw new NotFoundException('Demande de prière introuvable.');
    const commitment = await this.prisma.intercessorCommitment.findUnique({
      where: { requestId_intercessorId: { requestId, intercessorId } },
      select: {
        endReason: true,
        intercessor: {
          select: {
            id: true,
            userId: true,
            status: true,
            displayName: true,
            country: true,
          },
        },
      },
    });
    const intercessor =
      commitment?.intercessor ??
      (await this.prisma.intercessorProfile.findUnique({
        where: { id: intercessorId },
        select: {
          id: true,
          userId: true,
          status: true,
          displayName: true,
          country: true,
        },
      }));
    if (!intercessor) throw new NotFoundException('Intercesseur introuvable.');
    const block = offeringBlock({
      requestStatus: request.status,
      hasTestimony: request.testimony !== null,
      commitment,
      intercessorStatus: intercessor.status,
    });
    if (block) throw new ForbiddenException(OFFERING_BLOCK_MESSAGES[block]);
    if (intercessor.userId === userId) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous faire une offrande à vous-même.',
      );
    }
    const country = intercessor.country;
    if (!country.isActive) {
      throw new BadRequestException(
        'Les offrandes ne sont pas encore disponibles dans le pays de cet intercesseur.',
      );
    }
    return { request, intercessor, country };
  }

  /** Limites du pays (minimum et maximum des semences) : elles s'appliquent au montant donné. */
  private assertLimits(
    amount: number,
    country: {
      minAmount: Prisma.Decimal;
      maxAmount: Prisma.Decimal;
      currencySymbol: string;
    },
  ) {
    const min = Number(country.minAmount);
    const max = Number(country.maxAmount);
    if (amount < min) {
      throw new BadRequestException(
        `Le montant minimal est de ${formatMoney(min, country.currencySymbol)}.`,
      );
    }
    if (amount > max) {
      throw new BadRequestException(
        `Le montant maximal est de ${formatMoney(max, country.currencySymbol)}.`,
      );
    }
  }

  /** Devis : montant, frais de service (à la charge du fidèle), total à payer. */
  async quote(user: AuthUser, requestId: string, q: OfferingQuoteQueryDto) {
    const { intercessor, country } = await this.eligible(
      user.id,
      requestId,
      q.intercessorId,
    );
    this.assertLimits(q.amount, country);
    const provider = this.registry.forCountry(country);
    const isPsp = provider.requiresChannel === true;
    const channels = isPsp ? await provider.listChannels(country.iso2) : [];
    let channelType: ChannelType | null = null;
    if (isPsp && q.channel) {
      const found = channels.find((c) => c.code === q.channel);
      if (!found) throw new BadRequestException(CHANNEL_UNAVAILABLE);
      channelType = found.type;
    }
    const fee = this.fees.compute(
      PaymentType.INTERCESSOR_OFFERING,
      q.amount,
      {},
      country,
      channelType,
    );
    return {
      intercessorId: intercessor.id,
      provider: country.paymentProvider ?? ProviderCode.FINEOPAY_LINK,
      channel: isPsp ? (q.channel ?? null) : null,
      channels: channels.map((c) => ({
        code: c.code,
        name: c.name,
        type: c.type,
      })),
      /** Montant reçu par l'intercesseur */
      price: fee.price,
      serviceFee: fee.serviceFee,
      serviceFeeRate: fee.rate,
      /** Montant à payer */
      total: fee.total,
      net: fee.net,
      feeBearer: fee.bearer,
      providerFeesPaidByPayer: fee.providerFeesPaidByPayer,
      minAmount: Number(country.minAmount),
      maxAmount: Number(country.maxAmount),
      currency: country.currencyCode,
      currencySymbol: country.currencySymbol,
      currencyDecimals: country.currencyDecimals,
    };
  }

  /** Crée l'offrande (paiement INITIATED puis PENDING) et renvoie sa page de paiement. */
  async create(user: AuthUser, requestId: string, dto: CreateOfferingDto) {
    const { intercessor, country } = await this.eligible(
      user.id,
      requestId,
      dto.intercessorId,
    );
    let choice;
    try {
      choice = await resolveCheckout(this.registry, country, dto.channel);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 503) {
        this.logger.warn(
          'Offrande refusée : l’agrégateur n’est pas configuré.',
        );
      }
      throw error;
    }
    this.assertLimits(dto.amount, country);

    const payer = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        firstName: true,
        lastName: true,
        phone: true,
        contactPhone: true,
        email: true,
      },
    });
    // Frais de service figés ici ; toujours à la charge du fidèle (l'intercesseur reçoit le montant entier)
    const fee = this.fees.compute(
      PaymentType.INTERCESSOR_OFFERING,
      dto.amount,
      {},
      country,
      choice.channelType,
    );
    const ttlMs =
      this.config.get('FINEOPAY_PENDING_TTL_MINUTES', { infer: true }) * 60_000;
    const payment = await this.prisma.payment.create({
      data: {
        reference: newReference(),
        type: PaymentType.INTERCESSOR_OFFERING,
        status: PaymentStatus.INITIATED,
        provider: choice.provider.code,
        channel: choice.channel,
        amount: dto.amount,
        currencyCode: country.currencyCode,
        countryId: country.id,
        intercessorId: intercessor.id,
        prayerRequestId: requestId,
        anonymous: dto.anonymous === true,
        payerId: user.id,
        payerPhone: payer?.phone ?? payer?.contactPhone ?? null,
        message: dto.message?.trim() || null,
        serviceFeeRate: fee.rate,
        serviceFeeAmount: fee.serviceFee,
        feeBearer: fee.bearer,
        providerFeesPaidBy: fee.providerFeesPaidBy,
        totalAmount: fee.total,
        netAmount: fee.net,
        providerFeeRate: fee.providerFeeRate,
        providerFeeEstimate: fee.providerFeeEstimate,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });

    const web = this.config
      .get('PUBLIC_WEB_URL', { infer: true })
      .replace(/\/+$/, '');
    const returnUrl = `${web}/offrande/retour/${payment.id}${dto.client === 'app' ? '?from=app' : ''}`;
    const callbackUrl = `${this.config
      .get('PUBLIC_API_URL', { infer: true })
      .replace(/\/+$/, '')}/api/v1/payments/fineopay/callback`;
    const name = [payer?.firstName, payer?.lastName].filter(Boolean).join(' ');

    try {
      const checkout = await choice.provider.createPayment({
        amount: fee.total,
        currency: country.currencyCode,
        countryIso2: country.iso2,
        channel: choice.channel ?? undefined,
        reference: payment.reference,
        description: 'Offrande à un intercesseur',
        returnUrl,
        callbackUrl,
        payer: {
          name: name || undefined,
          phone: payment.payerPhone ?? undefined,
          email: payer?.email ?? undefined,
        },
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PENDING,
          checkoutUrl: checkout.checkoutUrl ?? null,
          providerReference: checkout.providerReference ?? null,
          partnerTransactionId: checkout.partnerTransactionId ?? null,
          ...(checkout.validationData?.length
            ? { validationData: checkout.validationData }
            : {}),
        },
      });
    } catch (error) {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.INITIATED },
        data: {
          status: PaymentStatus.FAILED,
          failureReason: 'checkout_creation_failed',
        },
      });
      await this.audit.log({
        actorId: user.id,
        action: 'payment.checkout_failed',
        entityType: 'Payment',
        entityId: payment.id,
        data: { reference: payment.reference },
      });
      this.logger.warn(
        `Création du paiement d’offrande impossible (${payment.reference}) : ${error instanceof Error ? error.message : 'erreur'}`,
      );
      throw checkoutFailure(error);
    }
    await this.audit.log({
      actorId: user.id,
      action: 'payment.created',
      entityType: 'Payment',
      entityId: payment.id,
      data: {
        reference: payment.reference,
        type: PaymentType.INTERCESSOR_OFFERING,
        amount: dto.amount,
        serviceFee: fee.serviceFee,
        total: fee.total,
        provider: choice.provider.code,
        channel: choice.channel,
        currency: country.currencyCode,
        intercessorId: intercessor.id,
        prayerRequestId: requestId,
      },
    });
    return this.get(user, payment.id);
  }

  /** Statut d'une offrande du fidèle connecté (page de retour du paiement). */
  async get(user: AuthUser, id: string) {
    const row = await this.prisma.payment.findFirst({
      where: {
        id,
        payerId: user.id,
        type: PaymentType.INTERCESSOR_OFFERING,
      },
      include: OFFERING_INCLUDE,
    });
    if (!row) throw new NotFoundException('Cette offrande est introuvable.');
    return this.view(row);
  }

  /** « Mes offrandes » : les plus récentes d'abord, paiements abandonnés exclus. */
  async listMine(user: AuthUser, query: OfferingListQueryDto) {
    const limit = query.limit ?? 20;
    const rows = await this.prisma.payment.findMany({
      where: {
        payerId: user.id,
        type: PaymentType.INTERCESSOR_OFFERING,
        status: { not: PaymentStatus.INITIATED },
      },
      include: OFFERING_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      items: await Promise.all(page.map((r) => this.view(r))),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }
}

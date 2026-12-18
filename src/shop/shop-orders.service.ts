import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { Env } from '../config/env.validation';
import {
  PaymentStatus,
  PaymentType,
  Prisma,
  ProductStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { FineoPayClient } from '../payments/fineopay.client';
import {
  CHANNEL_UNAVAILABLE,
  CheckoutChoice,
  checkoutFailure,
  resolveCheckout,
} from '../payments/providers/checkout';
import { PaymentProviderRegistry } from '../payments/providers/payment-provider.registry';
import { ChannelType } from '../payments/providers/payment-provider';
import { returnPathFor } from '../payments/return-path';
import { newReference, roundAmount } from '../payments/seed-rules';
import { ServiceFeeService } from '../payments/service-fee.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  CreateOrderDto,
  MyOrdersQueryDto,
  ShopQuoteQueryDto,
} from './dto/shop.dto';
import { releaseOrderOfPayment } from './order-settlement';
import { ORDER_INCLUDE, num, presentOrder } from './shop-presenter';
import {
  HARD_MAX_PER_ORDER,
  newOrderNumber,
  RESERVATION_MINUTES,
} from './shop-rules';

type Db = Prisma.TransactionClient;

/** Boutique côté fidèle : devis, commande avec réservation du stock, « mes achats ». */
@Injectable()
export class ShopOrdersService {
  private readonly logger = new Logger(ShopOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fineopay: FineoPayClient,
    private readonly audit: AuditService,
    private readonly fees: ServiceFeeService,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: StorageService,
    private providers?: PaymentProviderRegistry,
  ) {}

  /** Registre des agrégateurs ; sans registre (construction directe), FineoPay Lien seul. */
  private get registry(): PaymentProviderRegistry {
    return (this.providers ??= PaymentProviderRegistry.legacy(
      this.fineopay,
      this.config,
    ));
  }

  private get deps() {
    return {
      storage: this.storage,
      secret: this.config.getOrThrow('JWT_ACCESS_SECRET', { infer: true }),
    };
  }

  /**
   * Vérifie tout ce qu'une commande exige (produit visible, ministère vérifié et pays actif,
   * variante active, quantité, branche, stock) et calcule les montants. Sans effet : sert au devis
   * et à la création (dans la transaction).
   */
  async evaluate(
    db: Db,
    dto: ShopQuoteQueryDto,
    channelType: ChannelType | null = null,
  ) {
    const variant = await db.productVariant.findUnique({
      where: { id: dto.variantId },
      include: {
        product: {
          include: {
            organization: {
              select: {
                id: true,
                name: true,
                verificationStatus: true,
                seedFeeBearer: true,
                shopFeeBearer: true,
                ticketFeeBearer: true,
                country: true,
              },
            },
          },
        },
      },
    });
    const product = variant?.product;
    if (
      !variant ||
      !product ||
      !variant.isActive ||
      product.status !== ProductStatus.PUBLISHED ||
      product.hiddenAt !== null
    ) {
      throw new NotFoundException('Ce produit n’est plus disponible.');
    }
    const org = product.organization;
    const country = org.country;
    if (
      org.verificationStatus !== VerificationStatus.VERIFIED ||
      !country.isActive
    ) {
      throw new BadRequestException(
        'Cette église ne peut pas recevoir de commandes pour le moment.',
      );
    }
    const max = Math.min(
      product.maxPerOrder ?? HARD_MAX_PER_ORDER,
      HARD_MAX_PER_ORDER,
    );
    if (dto.quantity < 1 || dto.quantity > max) {
      throw new BadRequestException(
        `Vous pouvez commander ${max} exemplaire(s) au maximum.`,
      );
    }
    const branch = await db.branch.findFirst({
      where: { id: dto.branchId, organizationId: org.id, isActive: true },
      select: { id: true, name: true },
    });
    if (!branch) {
      throw new BadRequestException(
        'Choisissez une branche de retrait de cette église.',
      );
    }
    const stock = await db.productStock.findUnique({
      where: {
        variantId_branchId: { variantId: variant.id, branchId: branch.id },
      },
    });
    if (!stock || stock.quantity < dto.quantity) {
      throw new ConflictException(
        'Stock insuffisant dans cette branche. Choisissez une quantité plus petite ou une autre branche.',
      );
    }
    const unitPrice = num(variant.price);
    const subtotal = roundAmount(
      unitPrice * dto.quantity,
      country.currencyDecimals,
    );
    const fee = this.fees.compute(
      PaymentType.PURCHASE,
      subtotal,
      org,
      country,
      channelType,
    );
    return {
      variant,
      product,
      org,
      country,
      branch,
      stock,
      unitPrice,
      subtotal,
      fee,
    };
  }

  /** Devis public : prix, frais de service et total AVANT de payer. */
  async quote(dto: ShopQuoteQueryDto) {
    const probe = await this.evaluate(this.prisma, dto);
    const provider = this.registry.forCountry(probe.country);
    const isPsp = provider.requiresChannel;
    const channels = isPsp
      ? await provider.listChannels(probe.country.iso2)
      : [];
    let channelType: ChannelType | null = null;
    if (isPsp && dto.channel) {
      const found = channels.find((c) => c.code === dto.channel);
      if (!found) throw new BadRequestException(CHANNEL_UNAVAILABLE);
      channelType = found.type;
    }
    const e =
      channelType === null
        ? probe
        : await this.evaluate(this.prisma, dto, channelType);
    return {
      provider: provider.code,
      channel: isPsp ? (dto.channel ?? null) : null,
      channels: channels.map((c) => ({
        code: c.code,
        name: c.name,
        type: c.type,
      })),
      variantId: e.variant.id,
      productId: e.product.id,
      quantity: dto.quantity,
      unitPrice: e.unitPrice,
      subtotal: e.subtotal,
      serviceFee: e.fee.serviceFee,
      serviceFeeRate: e.fee.rate,
      total: e.fee.total,
      feeBearer: e.fee.bearer,
      providerFeesPaidByPayer: e.fee.providerFeesPaidByPayer,
      currency: e.country.currencyCode,
      currencySymbol: e.country.currencySymbol,
      currencyDecimals: e.country.currencyDecimals,
    };
  }

  /**
   * Crée la commande : transaction SÉRIALISABLE (vérifications, stock −q / réservé +q, commande,
   * lignes, paiement PURCHASE), puis lien FineoPay. Réservation de 30 minutes.
   */
  async create(user: AuthUser, dto: CreateOrderDto) {
    // Agrégateur actif du pays (le paiement se terminera avec lui) et canal choisi
    const countryRow = await this.prisma.productVariant.findUnique({
      where: { id: dto.variantId },
      select: {
        product: { select: { organization: { select: { country: true } } } },
      },
    });
    const country = countryRow?.product.organization.country;
    if (!country)
      throw new NotFoundException('Ce produit n’est plus disponible.');
    const choice = await resolveCheckout(this.registry, country, dto.channel);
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

    let created: {
      orderId: string;
      paymentId: string;
      reference: string;
      title: string;
      total: number;
      currency: string;
    };
    for (let attempt = 0; ; attempt++) {
      try {
        created = await this.prisma.$transaction(
          (tx) => this.reserve(tx, user, dto, payer, choice),
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        break;
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034'
        ) {
          throw new ConflictException(
            'Beaucoup de commandes en même temps. Réessayez dans un instant.',
          );
        }
        // Numéro de commande déjà pris (très rare) : on retente avec un autre
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002' &&
          attempt < 2
        ) {
          continue;
        }
        throw error;
      }
    }

    const web = this.config
      .get('PUBLIC_WEB_URL', { infer: true })
      .replace(/\/+$/, '');
    const returnUrl = `${web}${returnPathFor(PaymentType.PURCHASE, created.paymentId)}${dto.client === 'app' ? '?from=app' : ''}`;
    const callbackUrl = `${this.config
      .get('PUBLIC_API_URL', { infer: true })
      .replace(/\/+$/, '')}/api/v1/payments/fineopay/callback`;
    const name = [payer?.firstName, payer?.lastName].filter(Boolean).join(' ');
    try {
      const checkout = await choice.provider.createPayment({
        amount: created.total,
        currency: created.currency,
        countryIso2: country.iso2,
        channel: choice.channel ?? undefined,
        reference: created.reference,
        description: `Commande - ${created.title}`.slice(0, 120),
        returnUrl,
        callbackUrl,
        payer: {
          name: name || undefined,
          phone: payer?.phone ?? payer?.contactPhone ?? undefined,
          email: payer?.email ?? undefined,
        },
      });
      await this.prisma.payment.update({
        where: { id: created.paymentId },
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
      // Lien impossible : paiement en échec et stock rendu tout de suite
      await this.prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { id: created.paymentId, status: PaymentStatus.INITIATED },
          data: {
            status: PaymentStatus.FAILED,
            failureReason: 'checkout_creation_failed',
          },
        });
        await releaseOrderOfPayment(
          tx,
          created.paymentId,
          'CANCELLED',
          'checkout_failed',
        );
      });
      await this.audit.log({
        actorId: user.id,
        action: 'shop.order.checkout_failed',
        entityType: 'Order',
        entityId: created.orderId,
        data: { reference: created.reference },
      });
      this.logger.warn(
        `Lien de paiement boutique impossible (${created.reference}) : ${error instanceof Error ? error.message : 'erreur'}`,
      );
      throw checkoutFailure(error);
    }
    return this.get(user, created.orderId);
  }

  /** Corps de la transaction sérialisable de création. */
  private async reserve(
    tx: Db,
    user: AuthUser,
    dto: CreateOrderDto,
    payer: { phone: string | null; contactPhone: string | null } | null,
    choice: CheckoutChoice,
  ) {
    const e = await this.evaluate(tx, dto, choice.channelType);
    // Décompte conditionnel : jamais de stock négatif, même sans la sérialisation
    const taken = await tx.productStock.updateMany({
      where: { id: e.stock.id, quantity: { gte: dto.quantity } },
      data: {
        quantity: { decrement: dto.quantity },
        reserved: { increment: dto.quantity },
      },
    });
    if (taken.count === 0) {
      throw new ConflictException(
        'Stock insuffisant dans cette branche. Choisissez une quantité plus petite ou une autre branche.',
      );
    }
    const reservedUntil = new Date(Date.now() + RESERVATION_MINUTES * 60_000);
    const payment = await tx.payment.create({
      data: {
        reference: newReference(),
        type: PaymentType.PURCHASE,
        status: PaymentStatus.INITIATED,
        provider: choice.provider.code,
        channel: choice.channel,
        amount: e.subtotal,
        currencyCode: e.country.currencyCode,
        countryId: e.country.id,
        branchId: e.branch.id,
        payerId: user.id,
        payerPhone: payer?.phone ?? payer?.contactPhone ?? null,
        serviceFeeRate: e.fee.rate,
        serviceFeeAmount: e.fee.serviceFee,
        feeBearer: e.fee.bearer,
        providerFeesPaidBy: e.fee.providerFeesPaidBy,
        totalAmount: e.fee.total,
        netAmount: e.fee.net,
        providerFeeRate: e.fee.providerFeeRate,
        providerFeeEstimate: e.fee.providerFeeEstimate,
        expiresAt: reservedUntil,
      },
    });
    const order = await tx.order.create({
      data: {
        number: newOrderNumber(),
        buyerId: user.id,
        organizationId: e.org.id,
        branchId: e.branch.id,
        subtotal: e.subtotal,
        serviceFee: e.fee.serviceFee,
        total: e.fee.total,
        currencyCode: e.country.currencyCode,
        paymentId: payment.id,
        reservedUntil,
        items: {
          create: [
            {
              variantId: e.variant.id,
              productId: e.product.id,
              productTitle: e.product.title,
              variantName: e.variant.name,
              image: e.product.images[0] ?? null,
              unitPrice: e.unitPrice,
              quantity: dto.quantity,
              lineTotal: e.subtotal,
            },
          ],
        },
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: 'shop.order.create',
        entityType: 'Order',
        entityId: order.id,
        data: {
          number: order.number,
          reference: payment.reference,
          subtotal: e.subtotal,
          serviceFee: e.fee.serviceFee,
          total: e.fee.total,
          feeBearer: e.fee.bearer,
          providerFeesPaidBy: e.fee.providerFeesPaidBy,
          branchId: e.branch.id,
          variantId: e.variant.id,
          quantity: dto.quantity,
        },
      },
    });
    return {
      orderId: order.id,
      paymentId: payment.id,
      reference: payment.reference,
      title: `${e.product.title}${e.variant.name ? ` (${e.variant.name})` : ''}`,
      total: e.fee.total,
      currency: e.country.currencyCode,
    };
  }

  /** Détail d'une commande de l'acheteur (état après le retour du paiement). */
  async get(user: AuthUser, id: string) {
    // `id` : identifiant de la commande OU du paiement (la page de retour FineoPay n'a que ce dernier)
    const row = await this.prisma.order.findFirst({
      where: { OR: [{ id }, { paymentId: id }], buyerId: user.id },
      include: ORDER_INCLUDE,
    });
    if (!row) throw new NotFoundException('Cette commande est introuvable.');
    return presentOrder(row, this.deps, 'buyer');
  }

  /** « Mes achats » : les plus récents d'abord (curseur), commandes sans lien de paiement exclues. */
  async listMine(user: AuthUser, query: MyOrdersQueryDto) {
    const limit = query.limit ?? 20;
    const rows = await this.prisma.order.findMany({
      where: {
        buyerId: user.id,
        OR: [
          { cancelReason: null },
          { cancelReason: { not: 'checkout_failed' } },
        ],
      },
      include: ORDER_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      items: await Promise.all(
        page.map((r) => presentOrder(r, this.deps, 'buyer')),
      ),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }
}

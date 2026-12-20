import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccessService } from '../access/access.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AuditService } from '../common/audit/audit.service';
import { Env } from '../config/env.validation';
import {
  LiveReviewStatus,
  OrganizationKind,
  PaymentStatus,
  PaymentType,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSeedDto, MySeedListQueryDto } from './dto/seeds.dto';
import { seedPeriodWhere } from './seed-rules';
import { FineoPayClient } from './fineopay.client';
import { checkoutFailure, resolveCheckout } from './providers/checkout';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { formatMoney, newReference } from './seed-rules';
import { ServiceFeeService } from './service-fee.service';
import { presentSeed, SEED_INCLUDE } from './seeds.presenter';

@Injectable()
export class SeedsService {
  private readonly logger = new Logger(SeedsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fineopay: FineoPayClient,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly config: ConfigService<Env, true>,
    private readonly fees: ServiceFeeService,
    private providers?: PaymentProviderRegistry,
  ) {}

  /** Registre des agrégateurs ; sans registre (construction directe), FineoPay Lien seul. */
  private get registry(): PaymentProviderRegistry {
    return (this.providers ??= PaymentProviderRegistry.legacy(
      this.fineopay,
      this.config,
    ));
  }

  /**
   * Pas de semence vers la chaîne d'un serviteur de Dieu : elle n'a ni équipe ni portefeuille
   * retirable, l'argent y serait bloqué.
   */
  private assertSeedable(kind: OrganizationKind) {
    if (kind !== OrganizationKind.CHURCH) {
      throw new BadRequestException(
        'Les semences ne sont pas ouvertes pour ce contenu.',
      );
    }
  }

  /** Église bénéficiaire et libellé de la cible d'une semence. */
  private async resolveTarget(dto: CreateSeedDto) {
    const given = [dto.teachingId, dto.liveId, dto.organizationId].filter(
      Boolean,
    );
    if (given.length !== 1) {
      throw new BadRequestException(
        'Choisissez ce pour quoi vous semez : un message, un live ou une église.',
      );
    }
    const notOpen =
      'Cette église ne peut pas recevoir de semences pour le moment.';
    const orgSelect = {
      id: true,
      name: true,
      kind: true,
      verificationStatus: true,
      seedFeeBearer: true,
      shopFeeBearer: true,
      ticketFeeBearer: true,
      country: true,
    } as const;
    if (dto.teachingId) {
      const t = await this.prisma.teaching.findUnique({
        where: { id: dto.teachingId },
        include: {
          branch: { include: { organization: { select: orgSelect } } },
        },
      });
      if (!t || t.status !== TeachingStatus.PUBLISHED || t.hiddenByAdmin) {
        throw new NotFoundException('Ce message est introuvable.');
      }
      this.assertSeedable(t.branch.organization.kind);
      return {
        branchId: t.branchId,
        org: t.branch.organization,
        title: t.title,
        teachingId: t.id,
        liveId: undefined,
        notOpen,
      };
    }
    if (dto.liveId) {
      const l = await this.prisma.liveStream.findUnique({
        where: { id: dto.liveId },
        include: { organization: { select: orgSelect } },
      });
      if (
        !l ||
        l.hiddenByAdmin ||
        l.reviewStatus !== LiveReviewStatus.APPROVED
      ) {
        throw new NotFoundException('Ce live est introuvable.');
      }
      this.assertSeedable(l.organization.kind);
      const branchId =
        l.branchId ?? (await this.access.mainBranch(l.organizationId)).id;
      return {
        branchId,
        org: l.organization,
        title: l.title,
        teachingId: undefined,
        liveId: l.id,
        notOpen,
      };
    }
    const org = await this.prisma.organization.findUnique({
      where: { id: dto.organizationId },
      select: orgSelect,
    });
    if (!org) throw new NotFoundException('Cette église est introuvable.');
    this.assertSeedable(org.kind);
    const main = await this.access.mainBranch(org.id);
    return {
      branchId: main.id,
      org,
      title: org.name,
      teachingId: undefined,
      liveId: undefined,
      notOpen,
    };
  }

  /** Crée un paiement PENDING, appelle FineoPay et renvoie la semence avec son URL de paiement. */
  async create(user: AuthUser, dto: CreateSeedDto) {
    const target = await this.resolveTarget(dto);
    const country = target.org.country;
    // Agrégateur actif du pays (au moment de la création : le paiement se terminera avec lui)
    let choice;
    try {
      choice = await resolveCheckout(this.registry, country, dto.channel);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 503) {
        this.logger.warn('Semence refusée : l’agrégateur n’est pas configuré.');
      }
      throw error;
    }
    if (
      target.org.verificationStatus !== VerificationStatus.VERIFIED ||
      !country.isActive
    ) {
      throw new BadRequestException(target.notOpen);
    }

    // Limites du pays (elles s'appliquent au PRIX, pas au total)
    const min = Number(country.minAmount);
    const max = Number(country.maxAmount);
    if (dto.amount < min) {
      throw new BadRequestException(
        `Le montant minimal est de ${formatMoney(min, country.currencySymbol)}.`,
      );
    }
    if (dto.amount > max) {
      throw new BadRequestException(
        `Le montant maximal est de ${formatMoney(max, country.currencySymbol)}.`,
      );
    }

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
    // Frais de service figés ici : FA sur le prix, payeur choisi par le ministère
    const fee = this.fees.compute(
      PaymentType.SEED,
      dto.amount,
      target.org,
      country,
      choice.channelType,
    );
    const ttlMs =
      this.config.get('FINEOPAY_PENDING_TTL_MINUTES', { infer: true }) * 60_000;
    const payment = await this.prisma.payment.create({
      data: {
        reference: newReference(),
        type: PaymentType.SEED,
        status: PaymentStatus.INITIATED,
        provider: choice.provider.code,
        channel: choice.channel,
        amount: dto.amount,
        currencyCode: country.currencyCode,
        countryId: country.id,
        branchId: target.branchId,
        payerId: user.id,
        payerPhone: payer?.phone ?? payer?.contactPhone ?? null,
        teachingId: target.teachingId,
        liveId: target.liveId,
        message: dto.message?.trim() || null,
        // commissionRate / commissionAmount restent NULL : ancienne commission, historique seulement
        serviceFeeRate: fee.rate,
        serviceFeeAmount: fee.serviceFee,
        feeBearer: fee.bearer,
        providerFeesPaidBy: fee.providerFeesPaidBy, // mode figé à la création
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
    const returnUrl = `${web}/semer/retour/${payment.id}${dto.client === 'app' ? '?from=app' : ''}`;
    const callbackUrl = `${this.config
      .get('PUBLIC_API_URL', { infer: true })
      .replace(/\/+$/, '')}/api/v1/payments/fineopay/callback`;
    const name = [payer?.firstName, payer?.lastName].filter(Boolean).join(' ');

    try {
      const checkout = await choice.provider.createPayment({
        amount: fee.total, // montant total payé par le fidèle (prix + frais si le fidèle les paie)
        currency: country.currencyCode,
        countryIso2: country.iso2,
        channel: choice.channel ?? undefined,
        reference: payment.reference,
        description: `Semence - ${target.title}`.slice(0, 120),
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
        `Création du lien de paiement impossible (${payment.reference}) : ${error instanceof Error ? error.message : 'erreur'}`,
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
        amount: dto.amount,
        serviceFee: fee.serviceFee,
        total: fee.total,
        feeBearer: fee.bearer,
        providerFeesPaidBy: fee.providerFeesPaidBy,
        provider: choice.provider.code,
        channel: choice.channel,
        currency: country.currencyCode,
        branchId: target.branchId,
      },
    });
    return this.get(user, payment.id);
  }

  /** Statut d'une semence du fidèle connecté. */
  async get(user: AuthUser, id: string) {
    const row = await this.prisma.payment.findFirst({
      where: { id, payerId: user.id, type: PaymentType.SEED },
      include: SEED_INCLUDE,
    });
    if (!row) throw new NotFoundException('Cette semence est introuvable.');
    return presentSeed(row);
  }

  /** « Mes semences » : les plus récentes d'abord, paiements abandonnés exclus (INITIATED) ;
   * `from` (inclus) / `to` (exclu) limitent à une période (date de paiement, sinon de création). */
  async listMine(user: AuthUser, query: MySeedListQueryDto) {
    const limit = query.limit ?? 20;
    const rows = await this.prisma.payment.findMany({
      where: {
        payerId: user.id,
        type: PaymentType.SEED,
        status: { not: PaymentStatus.INITIATED },
        ...seedPeriodWhere(query.from, query.to),
      },
      include: SEED_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map(presentSeed),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }
}

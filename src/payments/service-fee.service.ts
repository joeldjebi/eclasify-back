import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  PaymentType,
  Prisma,
  ProviderFeesPaidBy,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeeQuoteQueryDto } from './dto/seeds.dto';
import { formatMoney } from './seed-rules';
import {
  computeServiceFee,
  estimateProviderFee,
  FeePaymentType,
  feeBearerFor,
  noServiceFee,
  providerFeesModeOf,
  serviceFeeRateFor,
} from './service-fee';

type CountryFees = Parameters<typeof serviceFeeRateFor>[1] & {
  currencyDecimals: number;
  providerFeeRate?: Prisma.Decimal | number | null;
  providerFeesPaidBy?: ProviderFeesPaidBy | null;
};
type OrgFees = Parameters<typeof feeBearerFor>[1];

/** Frais de service d'un paiement : une seule règle pour les semences, la boutique et les billets. */
@Injectable()
export class ServiceFeeService {
  constructor(private readonly prisma: PrismaService) {}

  /** Calcul pour une église (son pays et son choix de payeur) ; fonction sans accès base. */
  compute(
    type: FeePaymentType,
    price: number,
    org: OrgFees,
    country: CountryFees,
  ) {
    // Mode PAYER : le fidèle paie déjà les frais FineoPay, donc aucun frais de service Eclesify
    const mode = providerFeesModeOf(country);
    const providerFeesPaidByPayer = mode === ProviderFeesPaidBy.PAYER;
    const fee = providerFeesPaidByPayer
      ? noServiceFee(price)
      : computeServiceFee({
          price,
          ratePercent: serviceFeeRateFor(type, country),
          bearer: feeBearerFor(type, org),
          decimals: country.currencyDecimals,
        });
    const providerRate =
      country.providerFeeRate === null || country.providerFeeRate === undefined
        ? null
        : Number(country.providerFeeRate);
    return {
      ...fee,
      providerFeesPaidBy: mode,
      providerFeesPaidByPayer,
      providerFeeRate: providerRate,
      providerFeeEstimate: providerFeesPaidByPayer
        ? 0
        : providerRate === null
          ? null
          : estimateProviderFee({
              total: fee.total,
              providerRatePercent: providerRate,
              serviceFee: fee.serviceFee,
              decimals: country.currencyDecimals,
            }),
    };
  }

  /** Devis public : { price, serviceFee, total, net, feeBearer, currency… }. */
  async quote(q: FeeQuoteQueryDto) {
    const type = q.type ?? PaymentType.SEED;
    const branch = await this.prisma.branch.findUnique({
      where: { id: q.branchId },
      select: {
        organization: {
          select: {
            verificationStatus: true,
            seedFeeBearer: true,
            shopFeeBearer: true,
            ticketFeeBearer: true,
            country: true,
          },
        },
      },
    });
    if (!branch) throw new NotFoundException('Cette église est introuvable.');
    const org = branch.organization;
    const country = org.country;
    if (
      org.verificationStatus !== VerificationStatus.VERIFIED ||
      !country.isActive
    ) {
      throw new BadRequestException(
        type === PaymentType.SEED
          ? 'Cette église ne peut pas recevoir de semences pour le moment.'
          : 'Cette église ne peut pas recevoir de paiements pour le moment.',
      );
    }
    if (type === PaymentType.SEED) {
      // Les limites de semence du pays s'appliquent au PRIX
      const min = Number(country.minAmount);
      const max = Number(country.maxAmount);
      if (q.amount < min) {
        throw new BadRequestException(
          `Le montant minimal est de ${formatMoney(min, country.currencySymbol)}.`,
        );
      }
      if (q.amount > max) {
        throw new BadRequestException(
          `Le montant maximal est de ${formatMoney(max, country.currencySymbol)}.`,
        );
      }
    }
    const fee = this.compute(type, q.amount, org, country);
    return {
      type,
      price: fee.price,
      serviceFee: fee.serviceFee,
      serviceFeeRate: fee.rate,
      total: fee.total,
      net: fee.net,
      feeBearer: fee.bearer,
      providerFeesPaidByPayer: fee.providerFeesPaidByPayer,
      currency: country.currencyCode,
      currencySymbol: country.currencySymbol,
      currencyDecimals: country.currencyDecimals,
    };
  }
}

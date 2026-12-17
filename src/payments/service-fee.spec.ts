import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { CreateCountryDto } from '../countries/dto/create-country.dto';
import { UpdateCountryDto } from '../countries/dto/update-country.dto';
import {
  PaymentType,
  Prisma,
  ServiceFeeBearer,
} from '../generated/prisma/client';
import { FeeQuoteQueryDto } from './dto/seeds.dto';
import {
  computeServiceFee,
  estimateProviderFee,
  feeBearerFor,
  serviceFeeRateFor,
} from './service-fee';
import { ServiceFeeService } from './service-fee.service';

const PAYER = ServiceFeeBearer.PAYER;
const ORG = ServiceFeeBearer.ORGANIZATION;
const D = (n: number) => new Prisma.Decimal(n);

describe('calcul des frais de service', () => {
  it('le fidèle paie : prix + FA, la branche reçoit 100 % du prix', () => {
    expect(
      computeServiceFee({
        price: 10000,
        ratePercent: 5,
        bearer: PAYER,
        decimals: 0,
      }),
    ).toEqual({
      rate: 5,
      bearer: PAYER,
      price: 10000,
      serviceFee: 500,
      total: 10500,
      net: 10000,
    });
  });

  it('le ministère paie : le fidèle paie le prix, la branche reçoit prix − FA', () => {
    expect(
      computeServiceFee({
        price: 10000,
        ratePercent: 5,
        bearer: ORG,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 500, total: 10000, net: 9500 });
  });

  it('arrondit le FA au franc SUPÉRIEUR, sur le prix', () => {
    // 1999 × 7 % = 139,93 → 140
    expect(
      computeServiceFee({
        price: 1999,
        ratePercent: 7,
        bearer: PAYER,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 140, total: 2139, net: 1999 });
    // 101 × 5 % = 5,05 → 6
    expect(
      computeServiceFee({
        price: 101,
        ratePercent: 5,
        bearer: ORG,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 6, total: 101, net: 95 });
  });

  it('n’est pas faussé par les flottants (pas de franc de trop)', () => {
    // 5700 × 7 % = 399,00000000000006 en flottant : doit rester 399
    expect(
      computeServiceFee({
        price: 5700,
        ratePercent: 7,
        bearer: PAYER,
        decimals: 0,
      }).serviceFee,
    ).toBe(399);
    expect(
      computeServiceFee({
        price: 3000,
        ratePercent: 10,
        bearer: PAYER,
        decimals: 0,
      }).serviceFee,
    ).toBe(300);
  });

  it('respecte les décimales de la devise', () => {
    // 10,00 × 2,5 % = 0,25
    expect(
      computeServiceFee({
        price: 10,
        ratePercent: 2.5,
        bearer: PAYER,
        decimals: 2,
      }),
    ).toMatchObject({ serviceFee: 0.25, total: 10.25 });
    // 10,01 × 5 % = 0,5005 → 0,51
    expect(
      computeServiceFee({
        price: 10.01,
        ratePercent: 5,
        bearer: PAYER,
        decimals: 2,
      }).serviceFee,
    ).toBe(0.51);
  });

  it('taux absent ou nul : aucun frais', () => {
    expect(
      computeServiceFee({
        price: 5000,
        ratePercent: 0,
        bearer: PAYER,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 0, total: 5000, net: 5000 });
    expect(
      computeServiceFee({
        price: 5000,
        ratePercent: null,
        bearer: ORG,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 0, total: 5000, net: 5000 });
  });

  it('choisit le taux et le payeur selon le type (semences, boutique, billets)', () => {
    const country = {
      seedServiceFeeRate: D(5),
      shopServiceFeeRate: D(7),
      ticketServiceFeeRate: D(10),
    };
    expect(serviceFeeRateFor(PaymentType.SEED, country)).toBe(5);
    expect(serviceFeeRateFor(PaymentType.PURCHASE, country)).toBe(7);
    expect(serviceFeeRateFor(PaymentType.TICKET, country)).toBe(10);
    const org = {
      seedFeeBearer: ORG,
      shopFeeBearer: PAYER,
      ticketFeeBearer: ORG,
    };
    expect(feeBearerFor(PaymentType.SEED, org)).toBe(ORG);
    expect(feeBearerFor(PaymentType.PURCHASE, org)).toBe(PAYER);
    expect(feeBearerFor(PaymentType.TICKET, org)).toBe(ORG);
    expect(feeBearerFor(PaymentType.SEED, {})).toBe(PAYER);
  });

  it('boutique 7 % et billets 10 % sur 10 000', () => {
    expect(
      computeServiceFee({
        price: 10000,
        ratePercent: 7,
        bearer: PAYER,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 700, total: 10700 });
    expect(
      computeServiceFee({
        price: 10000,
        ratePercent: 10,
        bearer: ORG,
        decimals: 0,
      }),
    ).toMatchObject({ serviceFee: 1000, net: 9000 });
  });

  it('estime la part FineoPay, plafonnée au FA', () => {
    expect(
      estimateProviderFee({
        total: 10500,
        providerRatePercent: 3,
        serviceFee: 500,
        decimals: 0,
      }),
    ).toBe(315);
    expect(
      estimateProviderFee({
        total: 10500,
        providerRatePercent: 9,
        serviceFee: 500,
        decimals: 0,
      }),
    ).toBe(500);
    expect(
      estimateProviderFee({
        total: 10500,
        providerRatePercent: null,
        serviceFee: 500,
        decimals: 0,
      }),
    ).toBe(0);
  });
});

function quoteSetup(o: {
  branch?: object | null;
  seedBearer?: ServiceFeeBearer;
  verified?: boolean;
  active?: boolean;
  mode?: 'PAYER' | 'PLATFORM' | null;
}) {
  const branch =
    o.branch === null
      ? null
      : {
          organization: {
            verificationStatus: o.verified === false ? 'PENDING' : 'VERIFIED',
            seedFeeBearer: o.seedBearer ?? PAYER,
            shopFeeBearer: PAYER,
            ticketFeeBearer: ORG,
            country: {
              isActive: o.active !== false,
              currencyCode: 'XOF',
              currencySymbol: 'FCFA',
              currencyDecimals: 0,
              minAmount: D(100),
              maxAmount: D(1000000),
              seedServiceFeeRate: D(5),
              shopServiceFeeRate: D(7),
              ticketServiceFeeRate: D(10),
              providerFeeRate: null,
              // PLATFORM par défaut ici : ces tests vérifient le calcul des frais de service
              ...(o.mode === null
                ? {}
                : { providerFeesPaidBy: o.mode ?? 'PLATFORM' }),
            },
          },
        };
  const prisma = {
    branch: { findUnique: jest.fn().mockResolvedValue(branch) },
  };
  return new ServiceFeeService(prisma as never);
}

const q = (amount: number, type?: 'SEED' | 'PURCHASE' | 'TICKET') =>
  ({ branchId: 'b1', amount, type }) as FeeQuoteQueryDto;

describe('devis des frais de service', () => {
  it('semence payée par le fidèle (par défaut)', async () => {
    expect(await quoteSetup({}).quote(q(10000))).toEqual({
      type: 'SEED',
      price: 10000,
      serviceFee: 500,
      serviceFeeRate: 5,
      total: 10500,
      net: 10000,
      feeBearer: 'PAYER',
      providerFeesPaidByPayer: false,
      currency: 'XOF',
      currencySymbol: 'FCFA',
      currencyDecimals: 0,
    });
  });

  it('mode PAYER (le fidèle paie les frais FineoPay) : aucun frais de service', async () => {
    expect(await quoteSetup({ mode: 'PAYER' }).quote(q(10000))).toEqual({
      type: 'SEED',
      price: 10000,
      serviceFee: 0,
      serviceFeeRate: 0,
      total: 10000,
      net: 10000,
      feeBearer: 'PAYER',
      providerFeesPaidByPayer: true,
      currency: 'XOF',
      currencySymbol: 'FCFA',
      currencyDecimals: 0,
    });
  });

  it('mode PAYER : même si le ministère a choisi de payer, et pour boutique et billets', async () => {
    const s = quoteSetup({ mode: 'PAYER', seedBearer: ORG });
    expect(await s.quote(q(10000))).toMatchObject({
      serviceFee: 0,
      total: 10000,
      net: 10000,
      providerFeesPaidByPayer: true,
    });
    // le billet est réglé « ministère paie » dans ce faux : sans effet en mode PAYER
    expect(await s.quote(q(10000, 'TICKET'))).toMatchObject({
      serviceFee: 0,
      total: 10000,
      net: 10000,
    });
    expect(await s.quote(q(10000, 'PURCHASE'))).toMatchObject({
      serviceFee: 0,
      total: 10000,
    });
  });

  it('pays sans mode renseigné : traité comme PAYER', async () => {
    expect(await quoteSetup({ mode: null }).quote(q(10000))).toMatchObject({
      serviceFee: 0,
      total: 10000,
      providerFeesPaidByPayer: true,
    });
  });

  it('semence dont le ministère prend les frais en charge', async () => {
    expect(await quoteSetup({ seedBearer: ORG }).quote(q(10000))).toMatchObject(
      {
        serviceFee: 500,
        total: 10000,
        net: 9500,
        feeBearer: 'ORGANIZATION',
      },
    );
  });

  it('sert aussi la boutique et les billets', async () => {
    expect(await quoteSetup({}).quote(q(10000, 'PURCHASE'))).toMatchObject({
      type: 'PURCHASE',
      serviceFee: 700,
      total: 10700,
    });
    expect(await quoteSetup({}).quote(q(10000, 'TICKET'))).toMatchObject({
      type: 'TICKET',
      serviceFee: 1000,
      total: 10000,
      net: 9000,
      feeBearer: 'ORGANIZATION',
    });
  });

  it('les limites de semence s’appliquent au prix, pas aux autres types', async () => {
    await expect(quoteSetup({}).quote(q(50))).rejects.toThrow(
      'Le montant minimal est de 100 FCFA.',
    );
    await expect(quoteSetup({}).quote(q(2_000_000))).rejects.toThrow(
      BadRequestException,
    );
    expect(await quoteSetup({}).quote(q(50, 'PURCHASE'))).toMatchObject({
      price: 50,
    });
  });

  it('refuse une église inconnue, non vérifiée ou un pays fermé', async () => {
    await expect(quoteSetup({ branch: null }).quote(q(1000))).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      quoteSetup({ verified: false }).quote(q(1000)),
    ).rejects.toThrow(BadRequestException);
    await expect(quoteSetup({ active: false }).quote(q(1000))).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('validation des taux du pays', () => {
  const base = {
    iso2: 'ZZ',
    iso3: 'ZZZ',
    name: 'Pays',
    phoneCode: '+999',
    phoneLength: 10,
    currencyCode: 'XOF',
    currencySymbol: 'FCFA',
    currencyDecimals: 0,
    defaultLocale: 'fr',
    timezone: 'UTC',
    suggestedAmounts: [500],
    minAmount: 100,
    maxAmount: 100000,
  };
  const errors = async (extra: object) =>
    (
      await validate(plainToInstance(CreateCountryDto, { ...base, ...extra }))
    ).map((e) => e.property);

  it('accepte les taux de 0 à 50 % et le taux FineoPay vide', async () => {
    expect(
      await errors({
        seedServiceFeeRate: 5,
        shopServiceFeeRate: 7.5,
        ticketServiceFeeRate: 50,
        providerFeeRate: null,
      }),
    ).toEqual([]);
    expect(
      await errors({ seedServiceFeeRate: 0, providerFeeRate: 3.2 }),
    ).toEqual([]);
  });

  it('refuse un taux négatif, au-dessus de 50 % ou à plus de 2 décimales', async () => {
    expect(await errors({ seedServiceFeeRate: -1 })).toEqual([
      'seedServiceFeeRate',
    ]);
    expect(await errors({ shopServiceFeeRate: 50.01 })).toEqual([
      'shopServiceFeeRate',
    ]);
    expect(await errors({ ticketServiceFeeRate: 51 })).toEqual([
      'ticketServiceFeeRate',
    ]);
    expect(await errors({ providerFeeRate: 60 })).toEqual(['providerFeeRate']);
    expect(await errors({ seedServiceFeeRate: 5.123 })).toEqual([
      'seedServiceFeeRate',
    ]);
  });

  it('le mode des frais FineoPay : PAYER ou PLATFORM, facultatif', async () => {
    expect(await errors({})).toEqual([]);
    expect(await errors({ providerFeesPaidBy: 'PAYER' })).toEqual([]);
    expect(await errors({ providerFeesPaidBy: 'PLATFORM' })).toEqual([]);
    expect(await errors({ providerFeesPaidBy: 'NOBODY' })).toEqual([
      'providerFeesPaidBy',
    ]);
    const upd = plainToInstance(UpdateCountryDto, {
      providerFeesPaidBy: 'PLATFORM',
    });
    expect(await validate(upd)).toEqual([]);
  });

  it('la mise à jour d’un seul taux est valide', async () => {
    const dto = plainToInstance(UpdateCountryDto, { seedServiceFeeRate: 6 });
    expect(await validate(dto)).toEqual([]);
    const bad = plainToInstance(UpdateCountryDto, { seedServiceFeeRate: 80 });
    expect((await validate(bad)).map((e) => e.property)).toEqual([
      'seedServiceFeeRate',
    ]);
  });
});

import { ForbiddenException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  BranchRoleType,
  LedgerEntryType,
  PaymentStatus,
  PaymentType,
  Prisma,
  ProviderFeesPaidBy,
  ServiceFeeBearer,
} from '../generated/prisma/client';
import { UpdateServiceFeeSettingsDto } from '../organizations/dto/service-fee-settings.dto';
import { OrganizationsService } from '../organizations/organizations.service';
import { PaymentCallbackService } from './payment-callback.service';
import { SeedsService } from './seeds.service';
import { ServiceFeeService } from './service-fee.service';

const D = (n: number) => new Prisma.Decimal(n);

// ── Création d'une semence : le total part chez FineoPay, les bornes portent sur le prix ──

function seedSetup(
  bearer: ServiceFeeBearer,
  mode: ProviderFeesPaidBy = ProviderFeesPaidBy.PLATFORM,
) {
  const org = {
    id: 'o1',
    name: 'Église',
    kind: 'CHURCH',
    verificationStatus: 'VERIFIED',
    seedFeeBearer: bearer,
    shopFeeBearer: ServiceFeeBearer.PAYER,
    ticketFeeBearer: ServiceFeeBearer.PAYER,
    country: {
      id: 'c1',
      isActive: true,
      currencyCode: 'XOF',
      currencySymbol: 'FCFA',
      currencyDecimals: 0,
      minAmount: D(200),
      maxAmount: D(100000),
      commissionRate: D(2.5), // obsolète : ne doit plus compter
      seedServiceFeeRate: D(5),
      shopServiceFeeRate: D(7),
      ticketServiceFeeRate: D(10),
      providerFeeRate: D(3),
      providerFeesPaidBy: mode,
    },
  };
  const created: object[] = [];
  const prisma = {
    teaching: {
      findUnique: jest.fn().mockResolvedValue({
        id: 't1',
        title: 'Message',
        status: 'PUBLISHED',
        hiddenByAdmin: false,
        branchId: 'b1',
        branch: { organization: org },
      }),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ firstName: 'Awa' }) },
    payment: {
      create: jest.fn().mockImplementation(({ data }: { data: object }) => {
        created.push(data);
        return Promise.resolve({ id: 'p1', reference: 'ECL-X', ...data });
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1',
        reference: 'ECL-X',
        status: 'PENDING',
        amount: D(10000),
        totalAmount: D(bearer === 'PAYER' ? 10500 : 10000),
        serviceFeeAmount: D(500),
        serviceFeeRate: D(5),
        netAmount: D(bearer === 'PAYER' ? 10000 : 9500),
        feeBearer: bearer,
        currencyCode: 'XOF',
        country: { currencySymbol: 'FCFA' },
        branch: {
          id: 'b1',
          name: 'B',
          organization: { id: 'o1', name: 'Église', slug: 'e' },
        },
        teaching: { id: 't1', title: 'Message' },
        live: null,
        payer: null,
      }),
    },
  };
  const fineopay = {
    isConfigured: () => true,
    createCheckout: jest.fn().mockResolvedValue({
      paymentUrl: 'https://p.test/x',
      providerReference: 'L1',
    }),
  };
  const config = {
    get: (k: string) =>
      ({
        FINEOPAY_PENDING_TTL_MINUTES: 120,
        PUBLIC_WEB_URL: 'https://w.test',
        PUBLIC_API_URL: 'https://a.test',
      })[k],
  };
  const svc = new SeedsService(
    prisma as never,
    fineopay as never,
    { log: jest.fn() } as never,
    {} as never,
    config as never,
    new ServiceFeeService(prisma as never),
  );
  return { svc, prisma, fineopay, created };
}

describe('création d’une semence avec frais de service', () => {
  it('le fidèle paie : FineoPay reçoit prix + FA, le paiement fige tout', async () => {
    const { svc, fineopay, created } = seedSetup(ServiceFeeBearer.PAYER);
    const res = await svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
    });
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10500 }),
    );
    expect(created[0]).toMatchObject({
      type: PaymentType.SEED,
      amount: 10000,
      serviceFeeRate: 5,
      serviceFeeAmount: 500,
      feeBearer: 'PAYER',
      totalAmount: 10500,
      netAmount: 10000,
      providerFeeRate: 3,
      providerFeeEstimate: 315,
    });
    // l'ancienne commission n'est plus écrite
    expect(created[0]).not.toHaveProperty('commissionRate');
    expect(created[0]).not.toHaveProperty('commissionAmount');
    expect(res).toMatchObject({
      price: 10000,
      serviceFee: 500,
      total: 10500,
      netAmount: 10000,
      feeBearer: 'PAYER',
    });
  });

  it('le ministère paie : FineoPay reçoit le prix, l’église reçoit prix − FA', async () => {
    const { svc, fineopay, created } = seedSetup(ServiceFeeBearer.ORGANIZATION);
    const res = await svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
    });
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10000 }),
    );
    expect(created[0]).toMatchObject({
      amount: 10000,
      serviceFeeAmount: 500,
      feeBearer: 'ORGANIZATION',
      totalAmount: 10000,
      netAmount: 9500,
    });
    expect(res).toMatchObject({ total: 10000, netAmount: 9500 });
  });

  it('mode PAYER : aucun frais, FineoPay reçoit le prix, même si le ministère a choisi de payer', async () => {
    const { svc, fineopay, created } = seedSetup(
      ServiceFeeBearer.ORGANIZATION,
      ProviderFeesPaidBy.PAYER,
    );
    await svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
    });
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10000 }),
    );
    expect(created[0]).toMatchObject({
      amount: 10000,
      serviceFeeAmount: 0,
      serviceFeeRate: 0,
      totalAmount: 10000,
      netAmount: 10000,
      providerFeeEstimate: 0,
      providerFeesPaidBy: 'PAYER',
    });
  });

  it('mode PLATFORM : le mode est figé sur le paiement', async () => {
    const { svc, created } = seedSetup(ServiceFeeBearer.PAYER);
    await svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
    });
    expect(created[0]).toMatchObject({
      providerFeesPaidBy: 'PLATFORM',
      serviceFeeAmount: 500,
    });
  });

  it('les bornes du pays portent sur le prix, pas sur le total', async () => {
    const { svc } = seedSetup(ServiceFeeBearer.PAYER);
    // 99 000 + 5 % = 103 950 > maximum 100 000, mais le prix est dans les limites
    await expect(
      svc.create({ id: 'u1' } as never, { teachingId: 't1', amount: 99000 }),
    ).resolves.toBeDefined();
    await expect(
      svc.create({ id: 'u1' } as never, { teachingId: 't1', amount: 100001 }),
    ).rejects.toThrow('Le montant maximal est de 100 000 FCFA.');
  });
});

// ── succeed() : écritures du registre ──

interface Entry {
  walletId: string;
  type: LedgerEntryType;
  amount: number;
  description: string;
}

async function runSucceed(payment: object, providerFee?: number) {
  const entries: Entry[] = [];
  const updates: object[] = [];
  const full = {
    id: 'p1',
    reference: 'ECL-X',
    type: PaymentType.SEED,
    status: PaymentStatus.SUCCEEDED,
    branchId: 'b1',
    currencyCode: 'XOF',
    commissionAmount: null,
    serviceFeeAmount: null,
    feeBearer: null,
    providerFeesPaidBy: null,
    ...payment,
  };
  const tx = {
    payment: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockImplementation(({ data }: { data: object }) => {
        updates.push(data);
        return Promise.resolve({ count: 1 });
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(full),
    },
    wallet: {
      upsert: jest.fn().mockResolvedValue({ id: 'W-BRANCH' }),
      findFirst: jest.fn().mockResolvedValue({ id: 'W-PLATFORM' }),
      create: jest.fn(),
    },
    ledgerEntry: {
      create: jest.fn().mockImplementation(({ data }: { data: Entry }) => {
        entries.push(data);
        return Promise.resolve(data);
      }),
    },
  };
  const prisma = { $transaction: (fn: (t: unknown) => unknown) => fn(tx) };
  const svc = new PaymentCallbackService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const out = await (
    svc as unknown as {
      succeed: (id: string, n: object, fee?: number) => Promise<unknown>;
    }
  ).succeed('p1', { status: 'SUCCEEDED' }, providerFee);
  return { entries, updates, out };
}

const lines = (entries: Entry[]) =>
  entries.map((e) => [e.walletId, e.type, e.amount]);

describe('succeed() : registre', () => {
  it('nouveau paiement, le fidèle paie : +prix à la branche, +FA à la plateforme', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      totalAmount: D(10500),
      serviceFeeAmount: D(500),
      feeBearer: ServiceFeeBearer.PAYER,
    });
    expect(lines(entries)).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 10000],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 500],
    ]);
    expect(entries[0].description).toBe('Semence ECL-X');
  });

  it('nouveau paiement, le ministère paie : +prix, −FA à la branche, +FA à la plateforme', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      totalAmount: D(10000),
      serviceFeeAmount: D(500),
      feeBearer: ServiceFeeBearer.ORGANIZATION,
    });
    expect(lines(entries)).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 10000],
      ['W-BRANCH', 'PLATFORM_COMMISSION', -500],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 500],
    ]);
    expect(entries[1].description).toBe('Frais de service ECL-X');
  });

  it('frais nuls : une seule écriture', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      totalAmount: D(10000),
      serviceFeeAmount: D(0),
      feeBearer: ServiceFeeBearer.ORGANIZATION,
    });
    expect(lines(entries)).toEqual([['W-BRANCH', 'PAYMENT_RECEIVED', 10000]]);
  });

  it('autre type (billet) : même règle, libellé du type', async () => {
    const { entries } = await runSucceed({
      type: PaymentType.TICKET,
      amount: D(2000),
      totalAmount: D(2000),
      serviceFeeAmount: D(200),
      feeBearer: ServiceFeeBearer.ORGANIZATION,
    });
    expect(lines(entries)).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 2000],
      ['W-BRANCH', 'PLATFORM_COMMISSION', -200],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 200],
    ]);
    expect(entries[0].description).toBe('Billet ECL-X');
  });

  it('ancien paiement (commission, sans frais de service) : logique inchangée', async () => {
    const { entries } = await runSucceed({
      amount: D(1000),
      commissionAmount: D(25),
      netAmount: D(975),
    });
    expect(lines(entries)).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 1000],
      ['W-BRANCH', 'PLATFORM_COMMISSION', -25],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 25],
    ]);
    expect(entries[1].description).toBe('Commission ECL-X');
  });

  it('paiement figé PAYER : une seule écriture, +prix, aucune écriture plateforme', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      totalAmount: D(10000),
      serviceFeeAmount: D(0),
      feeBearer: ServiceFeeBearer.PAYER,
      providerFeesPaidBy: ProviderFeesPaidBy.PAYER,
    });
    expect(lines(entries)).toEqual([['W-BRANCH', 'PAYMENT_RECEIVED', 10000]]);
  });

  it('paiement figé PAYER : aucun frais même si une valeur de frais subsiste (ministère paie)', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      serviceFeeAmount: D(500),
      feeBearer: ServiceFeeBearer.ORGANIZATION,
      providerFeesPaidBy: ProviderFeesPaidBy.PAYER,
    });
    expect(lines(entries)).toEqual([['W-BRANCH', 'PAYMENT_RECEIVED', 10000]]);
  });

  it('paiement antérieur (mode NULL) avec frais de service : traité comme avant', async () => {
    const { entries } = await runSucceed({
      amount: D(10000),
      serviceFeeAmount: D(500),
      feeBearer: ServiceFeeBearer.ORGANIZATION,
      providerFeesPaidBy: null,
    });
    expect(lines(entries)).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 10000],
      ['W-BRANCH', 'PLATFORM_COMMISSION', -500],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 500],
    ]);
  });

  it('ancien paiement sans commission : +montant seulement', async () => {
    const { entries } = await runSucceed({ amount: D(1000) });
    expect(lines(entries)).toEqual([['W-BRANCH', 'PAYMENT_RECEIVED', 1000]]);
  });

  it('conserve les frais renvoyés par FineoPay pour le suivi, sans toucher au registre', async () => {
    const { updates, entries } = await runSucceed(
      {
        amount: D(10000),
        totalAmount: D(10500),
        serviceFeeAmount: D(500),
        feeBearer: ServiceFeeBearer.PAYER,
      },
      315,
    );
    expect(updates[0]).toMatchObject({ providerFeeReported: 315 });
    expect(entries).toHaveLength(2);
  });
});

// ── Callback : le montant attendu est le total envoyé à FineoPay ──

describe('cohérence du montant de la notification', () => {
  const svc = new PaymentCallbackService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const mismatch = (p: object, n: object) =>
    (
      svc as unknown as { mismatch: (p: object, n: object) => unknown }
    ).mismatch(p, n);

  it('compare au total ; ancien paiement (sans total) : au prix', () => {
    const p = { amount: D(10000), totalAmount: D(10500), currencyCode: 'XOF' };
    expect(mismatch(p, { amount: 10500 })).toBeNull();
    expect(mismatch(p, { amount: 10000 })).toEqual({
      expected: 10500,
      received: 10000,
    });
    const old = { amount: D(1000), totalAmount: null, currencyCode: 'XOF' };
    expect(mismatch(old, { amount: 1000 })).toBeNull();
  });
});

// ── Droits : seul l'ORG_ADMIN choisit qui paie les frais ──

describe('choix de qui paie les frais', () => {
  function orgSvc(isAdmin: boolean) {
    const prisma = {
      organization: {
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({
          seedFeeBearer: 'ORGANIZATION',
          shopFeeBearer: 'PAYER',
          ticketFeeBearer: 'PAYER',
          country: {
            seedServiceFeeRate: D(5),
            shopServiceFeeRate: D(7),
            ticketServiceFeeRate: D(10),
            providerFeesPaidBy: 'PAYER',
            currencyCode: 'XOF',
            currencySymbol: 'FCFA',
            currencyDecimals: 0,
          },
        }),
      },
    };
    const access = {
      assertOrgRole: jest
        .fn()
        .mockImplementation(() =>
          isAdmin
            ? Promise.resolve()
            : Promise.reject(new ForbiddenException('non')),
        ),
    };
    const audit = { log: jest.fn() };
    const svc = new OrganizationsService(
      prisma as never,
      access as never,
      audit as never,
      {} as never,
      {} as never,
      { enforceFor: jest.fn() } as never,
    );
    return { svc, prisma, access, audit };
  }

  it('un ORG_ADMIN lit et modifie ; l’audit est écrit', async () => {
    const { svc, prisma, access, audit } = orgSvc(true);
    const res = await svc.updateServiceFeeSettings('u1', 'o1', {
      seedFeeBearer: ServiceFeeBearer.ORGANIZATION,
    });
    expect(access.assertOrgRole).toHaveBeenCalledWith('u1', 'o1', [
      BranchRoleType.ORG_ADMIN,
    ]);
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { seedFeeBearer: 'ORGANIZATION' },
    });
    expect(audit.log).toHaveBeenCalled();
    expect(res).toMatchObject({
      seedFeeBearer: 'ORGANIZATION',
      providerFeesPaidBy: 'PAYER',
      rates: { seed: 5, shop: 7, ticket: 10 },
      currencyCode: 'XOF',
    });
  });

  it('un autre rôle est refusé, en lecture comme en écriture, sans rien écrire', async () => {
    const { svc, prisma } = orgSvc(false);
    await expect(svc.getServiceFeeSettings('u2', 'o1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      svc.updateServiceFeeSettings('u2', 'o1', {
        shopFeeBearer: ServiceFeeBearer.ORGANIZATION,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.organization.update).not.toHaveBeenCalled();
  });

  it('valide le payeur : PAYER ou ORGANIZATION seulement', async () => {
    const ok = plainToInstance(UpdateServiceFeeSettingsDto, {
      seedFeeBearer: 'PAYER',
      ticketFeeBearer: 'ORGANIZATION',
    });
    expect(await validate(ok)).toEqual([]);
    const bad = plainToInstance(UpdateServiceFeeSettingsDto, {
      shopFeeBearer: 'EVERYONE',
    });
    expect((await validate(bad)).map((e) => e.property)).toEqual([
      'shopFeeBearer',
    ]);
  });
});

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AdminWithdrawalsService } from '../admin/admin-withdrawals.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { Prisma } from '../generated/prisma/client';
import { CreateWithdrawalDto } from './dto/withdrawals.dto';
import { computeWithdrawalFee } from './service-fee';
import { WithdrawalsService } from './withdrawals.service';

const D = (n: number) => new Prisma.Decimal(n);
const user = { id: 'u1', isSuperAdmin: false } as AuthUser;
const ORG = 'org-1';
const BRANCH = 'br-1';

const dto: CreateWithdrawalDto = {
  branchId: BRANCH,
  amount: 5000,
  method: 'MOBILE_MONEY',
  provider: 'Orange Money',
  destination: '+2250700000000',
  holderName: 'Jean Kouassi',
};

interface Setup {
  verified?: boolean;
  minimum?: number | null;
  feeRate?: number;
  available?: number;
  active?: number;
  allowed?: string[];
  wallet?: object | null;
}

function setup(o: Setup = {}) {
  const tx = {
    branch: {
      findUnique: jest.fn().mockResolvedValue({
        organizationId: ORG,
        organization: {
          verificationStatus: o.verified === false ? 'PENDING' : 'VERIFIED',
          country: {
            currencyDecimals: 0,
            withdrawalFeeRate: D(o.feeRate ?? 0),
            minWithdrawalAmount:
              o.minimum === null ? null : D(o.minimum ?? 1000),
          },
        },
      }),
    },
    wallet: {
      findUnique: jest
        .fn()
        .mockResolvedValue(o.wallet === undefined ? { id: 'w1' } : o.wallet),
    },
    withdrawal: {
      count: jest.fn().mockResolvedValue(o.active ?? 0),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: { amount: Prisma.Decimal } }) =>
          Promise.resolve({ id: 'wd1', status: 'REQUESTED', ...data }),
        ),
    },
    ledgerEntry: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { amount: D(o.available ?? 20000) } }),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const seeds = {
    branchIds: jest.fn().mockResolvedValue(o.allowed ?? [BRANCH]),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new WithdrawalsService(
    prisma as never,
    seeds as never,
    audit as never,
  );
  return { service, tx, prisma, audit };
}

describe('WithdrawalsService.create', () => {
  it('crée la demande et réserve le montant (écriture WITHDRAWAL négative)', async () => {
    const { service, tx, prisma, audit } = setup();
    const res = await service.create(user, ORG, dto);
    expect(res).toMatchObject({ id: 'wd1', status: 'REQUESTED', amount: 5000 });
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
    const entry = (
      tx.ledgerEntry.create.mock.calls[0] as [
        { data: { type: string; amount: Prisma.Decimal } },
      ]
    )[0].data;
    expect(entry.type).toBe('WITHDRAWAL');
    expect(entry.amount.toNumber()).toBe(-5000);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'withdrawal.request' }),
    );
  });

  it('refuse sans droits sur la branche', async () => {
    const { service, tx } = setup({ allowed: ['autre'] });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.withdrawal.create).not.toHaveBeenCalled();
  });

  it('refuse un ministère non vérifié', async () => {
    const { service, tx } = setup({ verified: false });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.withdrawal.create).not.toHaveBeenCalled();
  });

  it('refuse un montant sous le minimum du pays', async () => {
    const { service, tx } = setup({ minimum: 10000 });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.withdrawal.create).not.toHaveBeenCalled();
  });

  it('refuse si le solde disponible est insuffisant', async () => {
    const { service, tx } = setup({ available: 4999 });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
  });

  it('accepte le retrait exact du solde disponible', async () => {
    const { service } = setup({ available: 5000 });
    await expect(service.create(user, ORG, dto)).resolves.toBeDefined();
  });

  it('refuse une seconde demande active sur le même portefeuille', async () => {
    const { service, tx } = setup({ active: 1 });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.withdrawal.create).not.toHaveBeenCalled();
  });

  it('refuse sans portefeuille', async () => {
    const { service } = setup({ wallet: null });
    await expect(service.create(user, ORG, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuse un numéro Mobile Money invalide', async () => {
    const { service, prisma } = setup();
    await expect(
      service.create(user, ORG, { ...dto, destination: '0700000000' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('computeWithdrawalFee', () => {
  it('arrondit les frais au franc supérieur', () => {
    expect(
      computeWithdrawalFee({ amount: 100000, ratePercent: 2.5, decimals: 0 }),
    ).toMatchObject({ fee: 2500, net: 97500 });
    expect(
      computeWithdrawalFee({ amount: 10001, ratePercent: 2.5, decimals: 0 }),
    ).toMatchObject({ fee: 251, net: 9750 });
    expect(
      computeWithdrawalFee({ amount: 20000, ratePercent: 2.5, decimals: 0 }),
    ).toMatchObject({ fee: 500, net: 19500 });
  });
  it('taux 0 ou absent : pas de frais', () => {
    expect(
      computeWithdrawalFee({ amount: 5000, ratePercent: 0, decimals: 0 }),
    ).toMatchObject({ fee: 0, net: 5000 });
    expect(
      computeWithdrawalFee({ amount: 5000, ratePercent: null, decimals: 0 }),
    ).toMatchObject({ fee: 0, net: 5000 });
  });
});

describe('WithdrawalsService.create : frais de retrait', () => {
  it('fige taux, frais et net, et réserve le montant entier', async () => {
    const { service, tx } = setup({ feeRate: 3 });
    const res = await service.create(user, ORG, { ...dto, amount: 5001 });
    // 5001 × 3 % = 150,03 → 151
    expect(res).toMatchObject({
      amount: 5001,
      feeRate: 3,
      feeAmount: 151,
      netAmount: 4850,
    });
    const data = (
      tx.withdrawal.create.mock.calls[0] as [
        { data: Record<string, Prisma.Decimal> },
      ]
    )[0].data;
    expect(data.feeAmount.toNumber()).toBe(151);
    expect(data.netAmount.toNumber()).toBe(4850);
    const entry = (
      tx.ledgerEntry.create.mock.calls[0] as [
        { data: { amount: Prisma.Decimal } },
      ]
    )[0].data;
    expect(entry.amount.toNumber()).toBe(-5001);
  });

  it('refuse si le net est nul ou négatif', async () => {
    const { service, tx } = setup({ feeRate: 50, minimum: null });
    // frais 100 % simulé impossible (max 50) : on force un taux > 100 via le pays
    const { service: s2, tx: tx2 } = setup({ feeRate: 150, minimum: null });
    await expect(s2.create(user, ORG, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx2.ledgerEntry.create).not.toHaveBeenCalled();
    await expect(service.create(user, ORG, dto)).resolves.toBeDefined();
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
  });

  it('le minimum du pays s’applique au montant retiré, pas au net', async () => {
    const { service } = setup({ feeRate: 10, minimum: 5000 });
    await expect(
      service.create(user, ORG, { ...dto, amount: 5000 }),
    ).resolves.toBeDefined();
  });
});

describe('WithdrawalsService.cancel', () => {
  function cancelSetup(moved: number) {
    const tx = {
      withdrawal: {
        updateMany: jest.fn().mockResolvedValue({ count: moved }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ walletId: 'w1', amount: D(5000) }),
      },
      ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      withdrawal: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ wallet: { branchId: BRANCH } }),
      },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new WithdrawalsService(
      prisma as never,
      { branchIds: jest.fn().mockResolvedValue([BRANCH]) } as never,
      { log: jest.fn() } as never,
    );
    return { service, tx };
  }

  it('annule une demande REQUESTED et libère la réserve une fois', async () => {
    const { service, tx } = cancelSetup(1);
    await service.cancel(user, ORG, 'wd1');
    expect(tx.withdrawal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'wd1', status: { in: ['REQUESTED'] } },
      }),
    );
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
  });

  it('refuse (et ne libère rien) si la demande n’est plus REQUESTED', async () => {
    const { service, tx } = cancelSetup(0);
    await expect(service.cancel(user, ORG, 'wd1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
  });
});

describe('AdminWithdrawalsService', () => {
  function adminSetup(moved: number, feeAmount: number | null = null) {
    const tx = {
      withdrawal: {
        updateMany: jest.fn().mockResolvedValue({ count: moved }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          walletId: 'w1',
          amount: D(5000),
          feeAmount: feeAmount === null ? null : D(feeAmount),
          providerReference: 'OM-12345',
          wallet: { currencyCode: 'XOF' },
        }),
      },
      wallet: {
        findFirst: jest.fn().mockResolvedValue({ id: 'pf1' }),
        create: jest.fn().mockResolvedValue({ id: 'pf-new' }),
      },
      ledgerEntry: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      withdrawal: {
        findUnique: jest.fn().mockResolvedValue({ id: 'wd1' }),
      },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const service = new AdminWithdrawalsService(
      prisma as never,
      audit as never,
    );
    jest.spyOn(service, 'detail').mockResolvedValue({ id: 'wd1' } as never);
    return { service, tx, audit };
  }

  it('approuve : REQUESTED → APPROVED sans écriture au registre', async () => {
    const { service, tx, audit } = adminSetup(1);
    await service.approve('sa1', 'wd1');
    const arg = (
      tx.withdrawal.updateMany.mock.calls[0] as [
        { where: { status: { in: string[] } }; data: { approvedById: string } },
      ]
    )[0];
    expect(arg.where.status.in).toEqual(['REQUESTED']);
    expect(arg.data.approvedById).toBe('sa1');
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'withdrawal.approve' }),
    );
  });

  it('refuse : un seul WITHDRAWAL_REVERSAL de +montant', async () => {
    const { service, tx } = adminSetup(1);
    await service.reject('sa1', 'wd1', 'Pièce manquante');
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
    const entry = (
      tx.ledgerEntry.create.mock.calls[0] as [
        { data: { type: string; amount: Prisma.Decimal } },
      ]
    )[0].data;
    expect(entry.type).toBe('WITHDRAWAL_REVERSAL');
    expect(entry.amount.toNumber()).toBe(5000);
  });

  it('un second refus (statut déjà changé) ne crée aucun reversal', async () => {
    const { service, tx, audit } = adminSetup(0);
    await expect(
      service.reject('sa1', 'wd1', 'Pièce manquante'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('paie : APPROVED → PAID avec référence et sans reversal', async () => {
    const { service, tx } = adminSetup(1);
    await service.pay('sa1', 'wd1', 'OM-12345');
    const arg = (
      tx.withdrawal.updateMany.mock.calls[0] as [
        {
          where: { status: { in: string[] } };
          data: { status: string; providerReference: string; paidAt: Date };
        },
      ]
    )[0];
    expect(arg.where.status.in).toEqual(['APPROVED']);
    expect(arg.data).toMatchObject({
      status: 'PAID',
      providerReference: 'OM-12345',
    });
    expect(arg.data.paidAt).toBeInstanceOf(Date);
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
  });

  it('échec : libère la réserve depuis APPROVED ou PROCESSING', async () => {
    const { service, tx } = adminSetup(1);
    await service.fail('sa1', 'wd1', 'Numéro injoignable');
    const where = (
      tx.withdrawal.updateMany.mock.calls[0] as [
        { where: { status: { in: string[] } } },
      ]
    )[0].where;
    expect(where.status.in).toEqual(['APPROVED', 'PROCESSING']);
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
  });

  it('paie avec frais : une écriture +frais sur le portefeuille plateforme', async () => {
    const { service, tx } = adminSetup(1, 150);
    await service.pay('sa1', 'wd1', 'OM-12345');
    expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
    const entry = (
      tx.ledgerEntry.create.mock.calls[0] as [
        {
          data: {
            walletId: string;
            type: string;
            amount: Prisma.Decimal;
            withdrawalId: string;
            description: string;
          };
        },
      ]
    )[0].data;
    expect(entry).toMatchObject({
      walletId: 'pf1',
      type: 'PLATFORM_COMMISSION',
      withdrawalId: 'wd1',
      description: 'Frais de retrait OM-12345',
    });
    expect(entry.amount.toNumber()).toBe(150);
  });

  it('paie avec frais : crée le portefeuille plateforme s’il manque', async () => {
    const { service, tx } = adminSetup(1, 150);
    tx.wallet.findFirst.mockResolvedValue(null);
    await service.pay('sa1', 'wd1', 'OM-12345');
    expect(tx.wallet.create).toHaveBeenCalledWith({
      data: { ownerType: 'PLATFORM', currencyCode: 'XOF' },
    });
    expect(
      (
        tx.ledgerEntry.create.mock.calls[0] as [{ data: { walletId: string } }]
      )[0].data.walletId,
    ).toBe('pf-new');
  });

  it('un second paiement (statut déjà changé) n’écrit aucun frais', async () => {
    const { service, tx } = adminSetup(0, 150);
    await expect(service.pay('sa1', 'wd1', 'OM-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
  });

  it('ancien retrait sans frais (feeAmount null) ou frais 0 : aucune écriture plateforme', async () => {
    for (const fee of [null, 0]) {
      const { service, tx } = adminSetup(1, fee);
      await service.pay('sa1', 'wd1', 'OM-12345');
      expect(tx.ledgerEntry.create).not.toHaveBeenCalled();
      expect(tx.wallet.create).not.toHaveBeenCalled();
    }
  });

  it('refus et échec avec frais : seulement la libération du montant entier', async () => {
    for (const run of [
      (svc: AdminWithdrawalsService) => svc.reject('sa1', 'wd1', 'Motif'),
      (svc: AdminWithdrawalsService) => svc.fail('sa1', 'wd1', 'Motif'),
    ]) {
      const { service, tx } = adminSetup(1, 150);
      await run(service);
      expect(tx.ledgerEntry.create).toHaveBeenCalledTimes(1);
      const entry = (
        tx.ledgerEntry.create.mock.calls[0] as [
          { data: { type: string; amount: Prisma.Decimal } },
        ]
      )[0].data;
      expect(entry.type).toBe('WITHDRAWAL_REVERSAL');
      expect(entry.amount.toNumber()).toBe(5000);
      expect(tx.wallet.findFirst).not.toHaveBeenCalled();
    }
  });
});

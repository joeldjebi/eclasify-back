import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AdminWithdrawalsService } from '../admin/admin-withdrawals.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { Prisma } from '../generated/prisma/client';
import { CreateWithdrawalDto } from './dto/withdrawals.dto';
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
  function adminSetup(moved: number) {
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
});

import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { searchWords } from '../common/dto/sort-query';
import {
  Prisma,
  WalletOwnerType,
  WithdrawalStatus,
} from '../generated/prisma/client';
import { OfferingNotifier } from '../payments/offering-notifier';
import {
  ACTIVE_WITHDRAWAL_STATUSES,
  periodFilter,
  TransitionInput,
  transitionWithdrawal,
} from '../payments/withdrawal-rules';
import { PrismaService } from '../prisma/prisma.service';
import { AdminWithdrawalListQueryDto } from './dto/withdrawals.dto';

const userSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
} satisfies Prisma.UserSelect;

const listInclude = {
  wallet: {
    select: {
      currencyCode: true,
      ownerType: true,
      branch: {
        select: {
          id: true,
          name: true,
          organization: {
            select: {
              id: true,
              name: true,
              country: { select: { iso2: true, name: true } },
            },
          },
        },
      },
      // Retrait d'un intercesseur : nom affiché, pays et vérification d'identité (nom à comparer au compte)
      intercessor: {
        select: {
          id: true,
          displayName: true,
          status: true,
          userId: true,
          country: { select: { iso2: true, name: true } },
          kyc: { select: { id: true, status: true, fullName: true } },
        },
      },
    },
  },
  requestedBy: { select: userSelect },
} satisfies Prisma.WithdrawalInclude;

type ListRow = Prisma.WithdrawalGetPayload<{ include: typeof listInclude }>;

const present = (w: ListRow) => ({
  id: w.id,
  createdAt: w.createdAt,
  status: w.status,
  amount: Number(w.amount),
  // Anciens retraits (sans frais figés) : frais 0, net = montant
  feeRate: Number(w.feeRate ?? 0),
  feeAmount: Number(w.feeAmount ?? 0),
  netAmount: Number(w.netAmount ?? w.amount),
  currencyCode: w.wallet.currencyCode,
  method: w.method,
  provider: w.provider,
  destination: w.destination,
  holderName: w.holderName,
  note: w.note,
  reason: w.failureReason,
  providerReference: w.providerReference,
  approvedAt: w.approvedAt,
  paidAt: w.paidAt,
  closedAt: w.closedAt,
  ownerType: w.wallet.ownerType,
  organization: w.wallet.branch?.organization ?? null,
  branch: w.wallet.branch
    ? { id: w.wallet.branch.id, name: w.wallet.branch.name }
    : null,
  // Bénéficiaire : « Intercesseur <nom> » ou le ministère
  beneficiary: w.wallet.intercessor
    ? `Intercesseur ${w.wallet.intercessor.displayName}`
    : (w.wallet.branch?.organization.name ?? null),
  intercessor: w.wallet.intercessor
    ? {
        id: w.wallet.intercessor.id,
        displayName: w.wallet.intercessor.displayName,
        status: w.wallet.intercessor.status,
        country: w.wallet.intercessor.country,
        kyc: w.wallet.intercessor.kyc
          ? {
              id: w.wallet.intercessor.kyc.id,
              status: w.wallet.intercessor.kyc.status,
              // Nom vérifié : doit correspondre au titulaire du compte Mobile Money
              fullName: w.wallet.intercessor.kyc.fullName,
            }
          : null,
        kycStatus: w.wallet.intercessor.kyc?.status ?? null,
      }
    : null,
  requestedBy: w.requestedBy,
});

/** Console Super Admin : examen des demandes de retrait (versement manuel hors application). */
@Injectable()
export class AdminWithdrawalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier?: OfferingNotifier,
  ) {}

  /** Demandes qui attendent une décision ou un versement (badge du menu). */
  async pendingCount() {
    const [requested, approved] = await Promise.all([
      this.prisma.withdrawal.count({
        where: { status: WithdrawalStatus.REQUESTED },
      }),
      this.prisma.withdrawal.count({
        where: { status: WithdrawalStatus.APPROVED },
      }),
    ]);
    return { count: requested + approved, requested, approved };
  }

  async list(q: AdminWithdrawalListQueryDto) {
    const createdAt = periodFilter(q.from, q.to);
    const organization: Prisma.OrganizationWhereInput = {
      ...(q.organizationId ? { id: q.organizationId } : {}),
      ...(q.country ? { country: { iso2: q.country.toUpperCase() } } : {}),
    };
    const iso = q.country?.toUpperCase();
    // Filtre de bénéficiaire : ministère (organisation, pays) et/ou intercesseur (pays)
    const walletFilter: Prisma.WalletWhereInput | null =
      q.owner === 'INTERCESSOR'
        ? {
            ownerType: WalletOwnerType.INTERCESSOR,
            ...(iso ? { intercessor: { country: { iso2: iso } } } : {}),
          }
        : q.owner === 'BRANCH' || q.organizationId
          ? {
              ownerType: WalletOwnerType.BRANCH,
              ...(Object.keys(organization).length
                ? { branch: { organization } }
                : {}),
            }
          : iso
            ? {
                OR: [
                  { branch: { organization } },
                  { intercessor: { country: { iso2: iso } } },
                ],
              }
            : null;
    const where: Prisma.WithdrawalWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(walletFilter ? { wallet: walletFilter } : {}),
      AND: searchWords(q.q).map((w) => ({
        OR: [
          { holderName: { contains: w, mode: 'insensitive' as const } },
          { providerReference: { contains: w, mode: 'insensitive' as const } },
          {
            wallet: {
              branch: { name: { contains: w, mode: 'insensitive' as const } },
            },
          },
          {
            wallet: {
              branch: {
                organization: {
                  name: { contains: w, mode: 'insensitive' as const },
                },
              },
            },
          },
          {
            wallet: {
              intercessor: {
                displayName: { contains: w, mode: 'insensitive' as const },
              },
            },
          },
          {
            wallet: {
              intercessor: {
                kyc: {
                  fullName: { contains: w, mode: 'insensitive' as const },
                },
              },
            },
          },
        ],
      })),
    };
    const order = q.order ?? 'desc';
    let orderBy: Prisma.WithdrawalOrderByWithRelationInput[];
    if (!q.sort) {
      // L'ordre de déclaration de l'enum place les demandes en attente en premier
      orderBy = [{ status: 'asc' }, { createdAt: 'desc' }];
    } else if (q.sort === 'organization') {
      orderBy = [
        { wallet: { branch: { organization: { name: order } } } },
        { createdAt: 'desc' },
      ];
    } else {
      orderBy = [{ [q.sort]: order }, { createdAt: 'desc' }];
    }
    const [rows, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        orderBy,
        include: listInclude,
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    return { items: rows.map(present), total, page: q.page, limit: q.limit };
  }

  /** Détail : demande, solde actuel du portefeuille, 10 dernières écritures, retraits précédents. */
  async detail(id: string) {
    const w = await this.prisma.withdrawal.findUnique({
      where: { id },
      include: {
        ...listInclude,
        approvedBy: { select: userSelect },
        paidBy: { select: userSelect },
        closedBy: { select: userSelect },
      },
    });
    if (!w) throw new NotFoundException('Demande de retrait introuvable.');
    const [ledger, available, reserved, entries, previous] = await Promise.all([
      this.prisma.ledgerEntry.aggregate({
        where: { walletId: w.walletId },
        _sum: { amount: true },
      }),
      this.prisma.ledgerEntry.aggregate({
        where: { walletId: w.walletId, availableAt: { lte: new Date() } },
        _sum: { amount: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: {
          walletId: w.walletId,
          status: { in: ACTIVE_WITHDRAWAL_STATUSES },
        },
        _sum: { amount: true },
      }),
      this.prisma.ledgerEntry.findMany({
        where: { walletId: w.walletId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 10,
        select: {
          id: true,
          type: true,
          amount: true,
          description: true,
          createdAt: true,
        },
      }),
      this.prisma.withdrawal.findMany({
        where: { walletId: w.walletId, id: { not: id } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          amount: true,
          feeAmount: true,
          netAmount: true,
          status: true,
          createdAt: true,
          paidAt: true,
          providerReference: true,
          failureReason: true,
        },
      }),
    ]);
    const reservedAmount = Number(reserved._sum.amount ?? 0);
    return {
      ...present(w),
      approvedBy: w.approvedBy,
      paidBy: w.paidBy,
      closedBy: w.closedBy,
      wallet: {
        // Fonds détenus : réserve des demandes en cours comprise
        balance: Number(ledger._sum.amount ?? 0) + reservedAmount,
        available: Number(available._sum.amount ?? 0),
        reserved: reservedAmount,
      },
      ledger: entries.map((e) => ({ ...e, amount: Number(e.amount) })),
      previous: previous.map((p) => ({
        ...p,
        amount: Number(p.amount),
        feeAmount: Number(p.feeAmount ?? 0),
        netAmount: Number(p.netAmount ?? p.amount),
      })),
    };
  }

  /** Applique une transition conditionnelle au statut attendu, puis la trace au journal. */
  private async move(
    actorId: string,
    id: string,
    action: string,
    input: Omit<TransitionInput, 'id'>,
    data: Prisma.InputJsonValue,
  ) {
    const exists = await this.prisma.withdrawal.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Demande de retrait introuvable.');
    const done = await this.prisma.$transaction((tx) =>
      transitionWithdrawal(tx, { ...input, id }),
    );
    if (!done) {
      throw new ConflictException(
        'Cette demande n’est plus dans l’état attendu : actualisez la page.',
      );
    }
    await this.audit.log({
      actorId,
      action,
      entityType: 'withdrawal',
      entityId: id,
      data,
    });
    await this.notifyIntercessor(id, action);
    return this.detail(id);
  }

  /** Push à l'intercesseur quand la demande de retrait est examinée (jamais bloquant). */
  private async notifyIntercessor(id: string, action: string) {
    const outcome = (
      {
        'withdrawal.approve': 'APPROVED',
        'withdrawal.pay': 'PAID',
        'withdrawal.reject': 'REJECTED',
        'withdrawal.fail': 'FAILED',
      } as const
    )[action as 'withdrawal.approve'];
    if (!outcome || !this.notifier) return;
    const w = await this.prisma.withdrawal.findUnique({
      where: { id },
      select: {
        wallet: { select: { intercessor: { select: { userId: true } } } },
      },
    });
    const userId = w?.wallet.intercessor?.userId;
    if (userId) void this.notifier.withdrawalDecision(userId, outcome);
  }

  approve(actorId: string, id: string) {
    return this.move(
      actorId,
      id,
      'withdrawal.approve',
      {
        from: [WithdrawalStatus.REQUESTED],
        data: {
          status: WithdrawalStatus.APPROVED,
          approvedById: actorId,
          approvedAt: new Date(),
        },
      },
      {},
    );
  }

  reject(actorId: string, id: string, reason: string) {
    return this.move(
      actorId,
      id,
      'withdrawal.reject',
      {
        from: [WithdrawalStatus.REQUESTED, WithdrawalStatus.APPROVED],
        reverse: true,
        description: 'Retrait refusé',
        data: {
          status: WithdrawalStatus.REJECTED,
          failureReason: reason,
          closedById: actorId,
          closedAt: new Date(),
        },
      },
      { reason },
    );
  }

  pay(actorId: string, id: string, providerReference: string) {
    return this.move(
      actorId,
      id,
      'withdrawal.pay',
      {
        from: [WithdrawalStatus.APPROVED],
        collectFee: true,
        data: {
          status: WithdrawalStatus.PAID,
          providerReference,
          paidById: actorId,
          paidAt: new Date(),
        },
      },
      { providerReference },
    );
  }

  fail(actorId: string, id: string, reason: string) {
    return this.move(
      actorId,
      id,
      'withdrawal.fail',
      {
        from: [WithdrawalStatus.APPROVED, WithdrawalStatus.PROCESSING],
        reverse: true,
        description: 'Retrait en échec',
        data: {
          status: WithdrawalStatus.FAILED,
          failureReason: reason,
          closedById: actorId,
          closedAt: new Date(),
        },
      },
      { reason },
    );
  }
}

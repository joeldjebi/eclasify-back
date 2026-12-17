import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AuditService } from '../common/audit/audit.service';
import {
  LedgerEntryType,
  PayoutMethod,
  Prisma,
  VerificationStatus,
  WalletOwnerType,
  WithdrawalStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateWithdrawalDto,
  OrgWithdrawalListQueryDto,
} from './dto/withdrawals.dto';
import { OrgSeedsService } from './org-seeds.service';
import { computeWithdrawalFee } from './service-fee';
import {
  ACTIVE_WITHDRAWAL_STATUSES,
  maskDestination,
  periodFilter,
  transitionWithdrawal,
} from './withdrawal-rules';

const E164 = /^\+[1-9]\d{7,14}$/;
const IBAN_LIKE = /^[A-Za-z0-9 -]{8,40}$/;

type Money = Prisma.Decimal;

/** Côté ministère : soldes par branche, demandes de retrait et annulation. */
@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly seeds: OrgSeedsService,
    private readonly audit: AuditService,
  ) {}

  /** Soldes de chaque branche accessible, avec les règles de retrait du pays. */
  async balances(user: AuthUser, organizationId: string) {
    const branchIds = await this.seeds.branchIds(user, organizationId);
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        verificationStatus: true,
        country: {
          select: {
            currencyCode: true,
            currencySymbol: true,
            currencyDecimals: true,
            minWithdrawalAmount: true,
            withdrawalFeeRate: true,
          },
        },
      },
    });
    if (!org) throw new NotFoundException('Église introuvable.');
    const rows = await this.prisma.$queryRaw<
      {
        branchId: string;
        branchName: string;
        walletId: string | null;
        ledger: number;
        available: number;
        received: number;
        reserved: number;
        active: number;
      }[]
    >`
      SELECT b.id::text AS "branchId", b.name AS "branchName", w.id::text AS "walletId",
        COALESCE((SELECT SUM(le.amount) FROM ledger_entries le WHERE le.wallet_id = w.id), 0)::float8 AS ledger,
        COALESCE((SELECT SUM(le.amount) FROM ledger_entries le
                  WHERE le.wallet_id = w.id AND le.available_at <= now()), 0)::float8 AS available,
        COALESCE((SELECT SUM(le.amount) FROM ledger_entries le
                  WHERE le.wallet_id = w.id
                    AND le.type IN ('PAYMENT_RECEIVED', 'PLATFORM_COMMISSION')), 0)::float8 AS received,
        COALESCE((SELECT SUM(wd.amount) FROM withdrawals wd
                  WHERE wd.wallet_id = w.id
                    AND wd.status::text IN ('REQUESTED', 'APPROVED', 'PROCESSING')), 0)::float8 AS reserved,
        (SELECT COUNT(*) FROM withdrawals wd
          WHERE wd.wallet_id = w.id
            AND wd.status::text IN ('REQUESTED', 'APPROVED', 'PROCESSING'))::int AS active
      FROM branches b
      LEFT JOIN wallets w ON w.branch_id = b.id
      WHERE b.id = ANY(${branchIds}::uuid[]) AND b.organization_id = ${organizationId}::uuid
      ORDER BY b.name`;
    const branches = rows.map((r) => ({
      branchId: r.branchId,
      branchName: r.branchName,
      hasWallet: r.walletId !== null,
      // Fonds détenus, y compris ceux réservés par une demande en cours
      balance: r.ledger + r.reserved,
      available: r.available,
      reserved: r.reserved,
      receivedNet: r.received,
      hasActiveWithdrawal: r.active > 0,
    }));
    const sum = (key: 'balance' | 'available' | 'reserved' | 'receivedNet') =>
      branches.reduce((n, b) => n + b[key], 0);
    return {
      currencyCode: org.country.currencyCode,
      currencySymbol: org.country.currencySymbol,
      currencyDecimals: org.country.currencyDecimals,
      minWithdrawalAmount:
        org.country.minWithdrawalAmount === null
          ? null
          : Number(org.country.minWithdrawalAmount),
      withdrawalFeeRate: Number(org.country.withdrawalFeeRate),
      verified: org.verificationStatus === VerificationStatus.VERIFIED,
      totals: {
        balance: sum('balance'),
        available: sum('available'),
        reserved: sum('reserved'),
        receivedNet: sum('receivedNet'),
      },
      branches,
    };
  }

  async list(
    user: AuthUser,
    organizationId: string,
    q: OrgWithdrawalListQueryDto,
  ) {
    const allowed = await this.seeds.branchIds(user, organizationId);
    if (q.branchId && !allowed.includes(q.branchId)) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur les retraits de cette branche.',
      );
    }
    const createdAt = periodFilter(q.from, q.to);
    const where: Prisma.WithdrawalWhereInput = {
      wallet: {
        branchId: q.branchId ? q.branchId : { in: allowed },
        ownerType: WalletOwnerType.BRANCH,
      },
      ...(q.status ? { status: q.status } : {}),
      ...(createdAt ? { createdAt } : {}),
    };
    const order = q.order ?? 'desc';
    const sort = q.sort ?? 'createdAt';
    const orderBy: Prisma.WithdrawalOrderByWithRelationInput[] = [
      { [sort]: order },
      ...(sort === 'createdAt' ? [] : [{ createdAt: 'desc' as const }]),
    ];
    const [rows, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        orderBy,
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: {
          wallet: {
            select: {
              currencyCode: true,
              branch: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    return {
      items: rows.map((w) => ({
        id: w.id,
        createdAt: w.createdAt,
        branchId: w.wallet.branch?.id ?? null,
        branch: w.wallet.branch?.name ?? null,
        amount: Number(w.amount),
        // Anciens retraits (sans frais figés) : frais 0, net = montant
        feeRate: Number(w.feeRate ?? 0),
        feeAmount: Number(w.feeAmount ?? 0),
        netAmount: Number(w.netAmount ?? w.amount),
        currencyCode: w.wallet.currencyCode,
        status: w.status,
        method: w.method,
        provider: w.provider,
        holderName: w.holderName,
        destination: maskDestination(w.destination),
        note: w.note,
        reason: w.failureReason,
        providerReference: w.providerReference,
        paidAt: w.paidAt,
      })),
      total,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Valide la destination selon le mode de versement. */
  private checkDestination(dto: CreateWithdrawalDto) {
    if (dto.method === PayoutMethod.MOBILE_MONEY) {
      if (!E164.test(dto.destination.replace(/\s+/g, ''))) {
        throw new BadRequestException(
          'Le numéro Mobile Money doit être au format international, par exemple +2250700000000.',
        );
      }
    } else if (!IBAN_LIKE.test(dto.destination)) {
      throw new BadRequestException(
        'Les coordonnées bancaires (RIB ou IBAN) sont invalides.',
      );
    }
  }

  /**
   * Demande de retrait. Tout se joue dans une transaction sérialisable : droits, ministère
   * vérifié, minimum du pays, solde disponible, une seule demande active, puis création du
   * retrait et écriture de réserve (WITHDRAWAL, négative).
   */
  async create(
    user: AuthUser,
    organizationId: string,
    dto: CreateWithdrawalDto,
  ) {
    const allowed = await this.seeds.branchIds(user, organizationId);
    if (!allowed.includes(dto.branchId)) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits pour retirer le solde de cette branche.',
      );
    }
    this.checkDestination(dto);
    const destination =
      dto.method === PayoutMethod.MOBILE_MONEY
        ? dto.destination.replace(/\s+/g, '')
        : dto.destination;

    let withdrawal;
    try {
      withdrawal = await this.prisma.$transaction(
        async (tx) => {
          const branch = await tx.branch.findUnique({
            where: { id: dto.branchId },
            select: {
              organizationId: true,
              organization: {
                select: {
                  verificationStatus: true,
                  country: {
                    select: {
                      currencyDecimals: true,
                      minWithdrawalAmount: true,
                      withdrawalFeeRate: true,
                    },
                  },
                },
              },
            },
          });
          if (!branch || branch.organizationId !== organizationId) {
            throw new NotFoundException('Branche introuvable.');
          }
          if (
            branch.organization.verificationStatus !==
            VerificationStatus.VERIFIED
          ) {
            throw new ForbiddenException(
              'Les retraits sont réservés aux églises vérifiées.',
            );
          }
          const amount: Money = new Prisma.Decimal(dto.amount);
          if (
            amount.decimalPlaces() >
            branch.organization.country.currencyDecimals
          ) {
            throw new BadRequestException(
              'Le montant comporte trop de décimales pour cette devise.',
            );
          }
          const minimum = branch.organization.country.minWithdrawalAmount;
          if (minimum && amount.lt(minimum)) {
            throw new BadRequestException(
              'Le montant est inférieur au minimum de retrait de votre pays.',
            );
          }
          // Frais figés à la demande : le net versé = montant − frais
          const fee = computeWithdrawalFee({
            amount: amount.toNumber(),
            ratePercent: Number(branch.organization.country.withdrawalFeeRate),
            decimals: branch.organization.country.currencyDecimals,
          });
          if (fee.net <= 0) {
            throw new BadRequestException(
              'Le montant est trop faible : après les frais de retrait, il ne resterait rien à verser.',
            );
          }
          const wallet = await tx.wallet.findUnique({
            where: { branchId: dto.branchId },
          });
          if (!wallet) {
            throw new BadRequestException(
              'Le solde disponible est insuffisant pour ce retrait.',
            );
          }
          const active = await tx.withdrawal.count({
            where: {
              walletId: wallet.id,
              status: { in: ACTIVE_WITHDRAWAL_STATUSES },
            },
          });
          if (active > 0) {
            throw new ConflictException(
              'Une demande de retrait est déjà en cours pour cette branche.',
            );
          }
          const sum = await tx.ledgerEntry.aggregate({
            where: { walletId: wallet.id, availableAt: { lte: new Date() } },
            _sum: { amount: true },
          });
          const available: Money = sum._sum.amount ?? new Prisma.Decimal(0);
          if (amount.gt(available)) {
            throw new BadRequestException(
              'Le solde disponible est insuffisant pour ce retrait.',
            );
          }
          const created = await tx.withdrawal.create({
            data: {
              walletId: wallet.id,
              amount,
              feeRate: new Prisma.Decimal(fee.rate),
              feeAmount: new Prisma.Decimal(fee.fee),
              netAmount: new Prisma.Decimal(fee.net),
              method: dto.method,
              provider: dto.provider,
              destination,
              holderName: dto.holderName,
              note: dto.note || null,
              requestedById: user.id,
            },
          });
          await tx.ledgerEntry.create({
            data: {
              walletId: wallet.id,
              type: LedgerEntryType.WITHDRAWAL,
              amount: amount.negated(),
              withdrawalId: created.id,
              description: 'Demande de retrait',
            },
          });
          return created;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2034'
      ) {
        throw new ConflictException(
          'Une autre opération est en cours sur ce solde. Réessayez dans un instant.',
        );
      }
      throw e;
    }
    await this.audit.log({
      actorId: user.id,
      action: 'withdrawal.request',
      entityType: 'withdrawal',
      entityId: withdrawal.id,
      data: {
        organizationId,
        branchId: dto.branchId,
        amount: dto.amount,
        method: dto.method,
      },
    });
    return {
      id: withdrawal.id,
      status: withdrawal.status,
      amount: Number(withdrawal.amount),
      feeRate: Number(withdrawal.feeRate ?? 0),
      feeAmount: Number(withdrawal.feeAmount ?? 0),
      netAmount: Number(withdrawal.netAmount ?? withdrawal.amount),
    };
  }

  /** Annulation par le demandeur ou un responsable : seulement tant que la demande n'est pas examinée. */
  async cancel(user: AuthUser, organizationId: string, id: string) {
    const allowed = await this.seeds.branchIds(user, organizationId);
    const w = await this.prisma.withdrawal.findUnique({
      where: { id },
      select: { wallet: { select: { branchId: true } } },
    });
    const branchId = w?.wallet.branchId;
    if (!w || !branchId || !allowed.includes(branchId)) {
      throw new NotFoundException('Demande de retrait introuvable.');
    }
    const done = await this.prisma.$transaction((tx) =>
      transitionWithdrawal(tx, {
        id,
        from: [WithdrawalStatus.REQUESTED],
        reverse: true,
        description: 'Retrait annulé par le demandeur',
        data: {
          status: WithdrawalStatus.CANCELLED,
          closedById: user.id,
          closedAt: new Date(),
        },
      }),
    );
    if (!done) {
      throw new ConflictException(
        'Cette demande a déjà été examinée : elle ne peut plus être annulée.',
      );
    }
    await this.audit.log({
      actorId: user.id,
      action: 'withdrawal.cancel',
      entityType: 'withdrawal',
      entityId: id,
      data: { organizationId },
    });
    return { id, status: WithdrawalStatus.CANCELLED };
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../../common/i18n/language';
import {
  LedgerEntryType,
  PayoutMethod,
  PaymentStatus,
  PaymentType,
  Prisma,
  WithdrawalStatus,
} from '../../generated/prisma/client';
import { computeWithdrawalFee } from '../../payments/service-fee';
import {
  ACTIVE_WITHDRAWAL_STATUSES,
  maskDestination,
  transitionWithdrawal,
} from '../../payments/withdrawal-rules';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateIntercessorWithdrawalDto,
  OfferingListQueryDto,
  WithdrawalQuoteQueryDto,
} from './dto/offerings.dto';
import { offeringDonorLabel, walletAmounts } from './offering-rules';

const E164 = /^\+[1-9]\d{7,14}$/;

/** Motifs pour lesquels un intercesseur ne peut pas retirer son solde. */
export type WithdrawBlock =
  'NOT_VERIFIED' | 'KYC_REQUIRED' | 'KYC_PENDING' | 'KYC_REJECTED';

export const WITHDRAW_BLOCK_MESSAGES: Record<WithdrawBlock, string> = {
  NOT_VERIFIED:
    'Votre profil d’intercesseur doit être validé pour retirer votre solde.',
  KYC_REQUIRED: 'Faites vérifier votre identité avant votre premier retrait.',
  KYC_PENDING:
    'Votre vérification d’identité est en cours d’examen. Vous pourrez retirer votre solde une fois validée.',
  KYC_REJECTED:
    'Votre vérification d’identité a été refusée. Renvoyez vos informations pour pouvoir retirer votre solde.',
};

/** Règle de retrait : profil validé (non suspendu) et identité vérifiée. */
export function withdrawBlock(
  profileStatus: string,
  kycStatus: string | null,
): WithdrawBlock | null {
  if (profileStatus !== 'VERIFIED') return 'NOT_VERIFIED';
  if (kycStatus === null) return 'KYC_REQUIRED';
  if (kycStatus === 'PENDING') return 'KYC_PENDING';
  if (kycStatus !== 'VERIFIED') return 'KYC_REJECTED';
  return null;
}

type Money = Prisma.Decimal;

/** Côté intercesseur : portefeuille d'offrandes et retraits (validation manuelle par le Super Admin). */
@Injectable()
export class IntercessorWalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Profil de l'utilisateur (404 s'il n'est pas intercesseur) avec son pays et sa vérification d'identité. */
  private async profileOf(userId: string) {
    const profile = await this.prisma.intercessorProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        status: true,
        country: {
          select: {
            currencyCode: true,
            currencySymbol: true,
            currencyDecimals: true,
            minWithdrawalAmount: true,
            withdrawalFeeRate: true,
          },
        },
        kyc: { select: { status: true, note: true } },
        wallet: { select: { id: true, currencyCode: true } },
      },
    });
    if (!profile) {
      throw new NotFoundException(
        'Vous n’avez pas encore de profil d’intercesseur.',
      );
    }
    return profile;
  }

  /** Soldes d'un portefeuille (registre) : fonds détenus, disponible, retraits en cours, total reçu. */
  async amountsOf(walletId: string | null) {
    if (!walletId) {
      return { balance: 0, available: 0, pending: 0, totalReceived: 0 };
    }
    const [ledger, available, reserved, received] = await Promise.all([
      this.prisma.ledgerEntry.aggregate({
        where: { walletId },
        _sum: { amount: true },
      }),
      this.prisma.ledgerEntry.aggregate({
        where: { walletId, availableAt: { lte: new Date() } },
        _sum: { amount: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { walletId, status: { in: ACTIVE_WITHDRAWAL_STATUSES } },
        _sum: { amount: true },
      }),
      this.prisma.ledgerEntry.aggregate({
        where: { walletId, type: LedgerEntryType.PAYMENT_RECEIVED },
        _sum: { amount: true },
      }),
    ]);
    return {
      ...walletAmounts({
        ledger: Number(ledger._sum.amount ?? 0),
        available: Number(available._sum.amount ?? 0),
        reserved: Number(reserved._sum.amount ?? 0),
      }),
      totalReceived: Number(received._sum.amount ?? 0),
    };
  }

  /** Résumé court du solde (profil `GET /me/intercessor`). */
  async summaryFor(profile: {
    id: string;
    country: { currencyCode: string; currencySymbol: string };
  }) {
    const wallet = await this.prisma.wallet.findUnique({
      where: { intercessorId: profile.id },
      select: { id: true },
    });
    const a = await this.amountsOf(wallet?.id ?? null);
    return {
      currency: profile.country.currencyCode,
      currencySymbol: profile.country.currencySymbol,
      balance: a.balance,
      available: a.available,
      pending: a.pending,
      totalReceived: a.totalReceived,
    };
  }

  /** `GET /me/intercessor/wallet` */
  async wallet(user: AuthUser, q: OfferingListQueryDto, lang: AppLanguage) {
    const profile = await this.profileOf(user.id);
    const c = profile.country;
    const a = await this.amountsOf(profile.wallet?.id ?? null);
    const limit = q.limit ?? 20;
    const [rows, withdrawals, active] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          intercessorId: profile.id,
          type: PaymentType.INTERCESSOR_OFFERING,
          status: PaymentStatus.SUCCEEDED,
        },
        select: {
          id: true,
          amount: true,
          paidAt: true,
          createdAt: true,
          message: true,
          anonymous: true,
          prayerRequestId: true,
          payer: { select: { firstName: true } },
          prayerRequest: {
            select: {
              need: { select: { slug: true, label: true, labelEn: true } },
            },
          },
        },
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
      profile.wallet
        ? this.prisma.withdrawal.findMany({
            where: { walletId: profile.wallet.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 20,
          })
        : Promise.resolve([]),
      profile.wallet
        ? this.prisma.withdrawal.count({
            where: {
              walletId: profile.wallet.id,
              status: { in: ACTIVE_WITHDRAWAL_STATUSES },
            },
          })
        : Promise.resolve(0),
    ]);
    const page = rows.slice(0, limit);
    const block = withdrawBlock(profile.status, profile.kyc?.status ?? null);
    return {
      currency: c.currencyCode,
      currencySymbol: c.currencySymbol,
      currencyDecimals: c.currencyDecimals,
      balance: a.balance,
      available: a.available,
      pending: a.pending,
      totalReceived: a.totalReceived,
      minWithdrawalAmount:
        c.minWithdrawalAmount === null ? null : Number(c.minWithdrawalAmount),
      withdrawalFeeRate: Number(c.withdrawalFeeRate),
      kycStatus: profile.kyc?.status ?? null,
      kycNote: profile.kyc?.status === 'REJECTED' ? profile.kyc.note : null,
      canWithdraw: block === null && active === 0,
      withdrawBlock: block,
      hasActiveWithdrawal: active > 0,
      offerings: {
        items: page.map((p) => ({
          id: p.id,
          amount: Number(p.amount),
          date: p.paidAt ?? p.createdAt,
          // Le prénom du fidèle, ou « Un fidèle » (offrande anonyme)
          from: offeringDonorLabel(p.payer?.firstName, p.anonymous, lang),
          message: p.message,
          subject: {
            requestId: p.prayerRequestId,
            need: p.prayerRequest?.need
              ? translated(
                  lang,
                  p.prayerRequest.need.label,
                  p.prayerRequest.need.labelEn,
                )
              : null,
            removed: p.prayerRequestId === null,
          },
        })),
        nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      },
      withdrawals: withdrawals.map(presentWithdrawal),
    };
  }

  /** Frais et net d'un retrait, et ce qui le bloque éventuellement. */
  async quote(user: AuthUser, q: WithdrawalQuoteQueryDto) {
    const profile = await this.profileOf(user.id);
    const c = profile.country;
    const fee = computeWithdrawalFee({
      amount: q.amount,
      ratePercent: Number(c.withdrawalFeeRate),
      decimals: c.currencyDecimals,
    });
    const a = await this.amountsOf(profile.wallet?.id ?? null);
    return {
      currency: c.currencyCode,
      currencySymbol: c.currencySymbol,
      amount: q.amount,
      feeRate: fee.rate,
      fee: fee.fee,
      net: fee.net,
      available: a.available,
      minWithdrawalAmount:
        c.minWithdrawalAmount === null ? null : Number(c.minWithdrawalAmount),
      withdrawBlock: withdrawBlock(profile.status, profile.kyc?.status ?? null),
    };
  }

  /**
   * Demande de retrait Mobile Money. Une transaction sérialisable relit tout (profil non suspendu,
   * identité vérifiée, minimum, frais, une seule demande active, solde disponible) puis réserve le
   * montant (écriture WITHDRAWAL négative). Aucun versement automatique : le Super Admin valide.
   */
  async createWithdrawal(user: AuthUser, dto: CreateIntercessorWithdrawalDto) {
    const phone = dto.phone.replace(/\s+/g, '');
    if (!E164.test(phone)) {
      throw new BadRequestException(
        'Le numéro Mobile Money doit être au format international, par exemple +2250700000000.',
      );
    }
    let withdrawal;
    try {
      withdrawal = await this.prisma.$transaction(
        async (tx) => {
          const profile = await tx.intercessorProfile.findUnique({
            where: { userId: user.id },
            select: {
              id: true,
              status: true,
              country: {
                select: {
                  currencyDecimals: true,
                  minWithdrawalAmount: true,
                  withdrawalFeeRate: true,
                },
              },
              kyc: { select: { status: true, fullName: true } },
              wallet: { select: { id: true } },
            },
          });
          if (!profile) {
            throw new NotFoundException(
              'Vous n’avez pas encore de profil d’intercesseur.',
            );
          }
          const block = withdrawBlock(
            profile.status,
            profile.kyc?.status ?? null,
          );
          if (block)
            throw new ForbiddenException(WITHDRAW_BLOCK_MESSAGES[block]);
          const amount: Money = new Prisma.Decimal(dto.amount);
          const minimum = profile.country.minWithdrawalAmount;
          if (minimum && amount.lt(minimum)) {
            throw new BadRequestException(
              'Le montant est inférieur au minimum de retrait de votre pays.',
            );
          }
          const fee = computeWithdrawalFee({
            amount: amount.toNumber(),
            ratePercent: Number(profile.country.withdrawalFeeRate),
            decimals: profile.country.currencyDecimals,
          });
          if (fee.net <= 0) {
            throw new BadRequestException(
              'Le montant est trop faible : après les frais de retrait, il ne resterait rien à verser.',
            );
          }
          if (!profile.wallet) {
            throw new BadRequestException(
              'Le solde disponible est insuffisant pour ce retrait.',
            );
          }
          const walletId = profile.wallet.id;
          const active = await tx.withdrawal.count({
            where: { walletId, status: { in: ACTIVE_WITHDRAWAL_STATUSES } },
          });
          if (active > 0) {
            throw new ConflictException(
              'Une demande de retrait est déjà en cours.',
            );
          }
          const sum = await tx.ledgerEntry.aggregate({
            where: { walletId, availableAt: { lte: new Date() } },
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
              walletId,
              amount,
              feeRate: new Prisma.Decimal(fee.rate),
              feeAmount: new Prisma.Decimal(fee.fee),
              netAmount: new Prisma.Decimal(fee.net),
              method: PayoutMethod.MOBILE_MONEY,
              provider: dto.operator,
              destination: phone,
              // Le titulaire attendu est le nom vérifié (KYC) : le Super Admin le compare au compte
              holderName: profile.kyc!.fullName,
              requestedById: user.id,
            },
          });
          await tx.ledgerEntry.create({
            data: {
              walletId,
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
      data: { intercessor: true, amount: dto.amount, operator: dto.operator },
    });
    return presentWithdrawal(withdrawal);
  }

  /** Annulation par l'intercesseur, tant que la demande n'est pas examinée (une seule contre-passation). */
  async cancelWithdrawal(user: AuthUser, id: string) {
    const w = await this.prisma.withdrawal.findFirst({
      where: { id, wallet: { intercessor: { userId: user.id } } },
      select: { id: true },
    });
    if (!w) throw new NotFoundException('Demande de retrait introuvable.');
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
      data: { intercessor: true },
    });
    return { id, status: WithdrawalStatus.CANCELLED };
  }
}

function presentWithdrawal(w: {
  id: string;
  amount: Prisma.Decimal;
  feeRate: Prisma.Decimal | null;
  feeAmount: Prisma.Decimal | null;
  netAmount: Prisma.Decimal | null;
  status: WithdrawalStatus;
  provider: string | null;
  destination: string;
  failureReason: string | null;
  createdAt: Date;
  paidAt: Date | null;
}) {
  return {
    id: w.id,
    status: w.status,
    amount: Number(w.amount),
    feeRate: Number(w.feeRate ?? 0),
    feeAmount: Number(w.feeAmount ?? 0),
    netAmount: Number(w.netAmount ?? w.amount),
    operator: w.provider,
    destination: maskDestination(w.destination),
    reason: w.failureReason,
    createdAt: w.createdAt,
    paidAt: w.paidAt,
  };
}

import {
  LedgerEntryType,
  Prisma,
  WalletOwnerType,
  WithdrawalStatus,
} from '../generated/prisma/client';

/** Demandes qui réservent encore le solde du portefeuille. */
export const ACTIVE_WITHDRAWAL_STATUSES: WithdrawalStatus[] = [
  WithdrawalStatus.REQUESTED,
  WithdrawalStatus.APPROVED,
  WithdrawalStatus.PROCESSING,
];

/** Une date seule (AAAA-MM-JJ) en borne de fin couvre toute la journée. */
export function dayEnd(to: string): Date {
  const date = new Date(to);
  if (to.length <= 10) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

/** Filtre de période [from, to] sur une date. */
export function periodFilter(
  from?: string,
  to?: string,
): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from ? { gte: new Date(from) } : {}),
    ...(to ? { lt: dayEnd(to) } : {}),
  };
}

/** Destination masquée (numéro ou IBAN) : seuls les 4 derniers caractères restent visibles. */
export function maskDestination(destination: string): string {
  const compact = destination.replace(/\s+/g, '');
  if (compact.length <= 4) return compact;
  return `${'•'.repeat(Math.min(compact.length - 4, 8))}${compact.slice(-4)}`;
}

export interface TransitionInput {
  id: string;
  /** Statuts de départ acceptés. */
  from: WithdrawalStatus[];
  /** Champs à écrire (dont le nouveau statut). */
  data: Prisma.WithdrawalUncheckedUpdateManyInput;
  /** Libère la réserve (refus, échec, annulation) par une écriture de +montant. */
  reverse?: boolean;
  /**
   * Paiement : crédite le portefeuille PLATFORM des frais de retrait (PLATFORM_COMMISSION),
   * dans la même transaction. Sans effet pour un retrait sans frais.
   */
  collectFee?: boolean;
  description?: string;
}

/**
 * Change le statut d'un retrait, à l'intérieur d'une transaction : la mise à jour est
 * conditionnelle au statut attendu, donc un retrait ne peut être libéré qu'une seule fois
 * (jamais deux WITHDRAWAL_REVERSAL). Renvoie false si le statut ne correspondait plus.
 */
export async function transitionWithdrawal(
  tx: Prisma.TransactionClient,
  input: TransitionInput,
): Promise<boolean> {
  const moved = await tx.withdrawal.updateMany({
    where: { id: input.id, status: { in: input.from } },
    data: input.data,
  });
  if (moved.count === 0) return false;
  if (input.reverse) {
    const w = await tx.withdrawal.findUniqueOrThrow({
      where: { id: input.id },
      select: { walletId: true, amount: true },
    });
    await tx.ledgerEntry.create({
      data: {
        walletId: w.walletId,
        type: LedgerEntryType.WITHDRAWAL_REVERSAL,
        amount: w.amount,
        withdrawalId: input.id,
        description: input.description ?? 'Retrait libéré',
      },
    });
  }
  if (input.collectFee) {
    const w = await tx.withdrawal.findUniqueOrThrow({
      where: { id: input.id },
      select: {
        feeAmount: true,
        providerReference: true,
        wallet: { select: { currencyCode: true } },
      },
    });
    if (w.feeAmount && w.feeAmount.gt(0)) {
      const currencyCode = w.wallet.currencyCode;
      const platform =
        (await tx.wallet.findFirst({
          where: { ownerType: WalletOwnerType.PLATFORM, currencyCode },
        })) ??
        (await tx.wallet.create({
          data: { ownerType: WalletOwnerType.PLATFORM, currencyCode },
        }));
      await tx.ledgerEntry.create({
        data: {
          walletId: platform.id,
          type: LedgerEntryType.PLATFORM_COMMISSION,
          amount: w.feeAmount,
          withdrawalId: input.id,
          description: `Frais de retrait ${w.providerReference ?? input.id}`,
        },
      });
    }
  }
  return true;
}

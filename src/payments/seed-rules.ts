import { randomBytes } from 'node:crypto';

const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomChars(n: number): string {
  const bytes = randomBytes(n);
  return Array.from(bytes, (b) => REF_CHARS[b % REF_CHARS.length]).join('');
}

/** Référence unique envoyée à FineoPay : ECL-XXXXXXXX-XXXXXXXX (sans caractères ambigus). */
export function newReference(): string {
  return `ECL-${randomChars(8)}-${randomChars(8)}`;
}

/** Numéro de reçu : REC-AAAAMM-XXXXXXXX. */
export function newReceiptNumber(now = new Date()): string {
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `REC-${ym}-${randomChars(8)}`;
}

/** Arrondi à `decimals` décimales (0 pour le FCFA). */
export function roundAmount(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Commission et net d'un montant, selon un taux en % (absent = 0). */
export function splitCommission(
  amount: number,
  ratePercent: number | null | undefined,
  decimals: number,
): { commission: number; net: number } {
  const rate = ratePercent && ratePercent > 0 ? ratePercent : 0;
  const commission = roundAmount((amount * rate) / 100, decimals);
  return { commission, net: roundAmount(amount - commission, decimals) };
}

/** Montant lisible dans un message : « 2 000 FCFA » (espaces ordinaires). */
export function formatMoney(amount: number, symbol: string): string {
  const grouped = new Intl.NumberFormat('fr-FR')
    .format(amount)
    .replace(/\s/g, ' ');
  return `${grouped} ${symbol}`;
}

/**
 * Filtre Prisma d'une période (from inclus, to exclu) sur la date de paiement, ou de création
 * tant que le paiement n'a pas abouti. Sans borne : aucun filtre.
 */
export function seedPeriodWhere(from?: string, to?: string) {
  if (!from && !to) return {};
  const range = {
    ...(from ? { gte: new Date(from) } : {}),
    ...(to ? { lt: new Date(to) } : {}),
  };
  return {
    OR: [{ paidAt: range }, { paidAt: null, createdAt: range }],
  };
}

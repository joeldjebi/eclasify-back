import {
  PaymentType,
  ProviderFeesPaidBy,
  ServiceFeeBearer,
} from '../generated/prisma/client';

/**
 * Frais de service (FA), commun aux semences, à la boutique et aux billets.
 *
 * FA = prix × taux du pays (par type de paiement), arrondi au franc SUPÉRIEUR (selon les décimales
 * de la devise) et TOUJOURS calculé sur le prix, jamais sur le total.
 * En coulisse, FA = frais FineoPay (FAF) + commission Eclesify (CE).
 *  - PAYER : le fidèle paie prix + FA, la branche reçoit 100 % du prix.
 *  - ORGANIZATION : le fidèle paie le prix, la branche reçoit prix − FA.
 */

/** Types de paiement soumis aux frais de service. */
export const FEE_PAYMENT_TYPES = [
  PaymentType.SEED,
  PaymentType.PURCHASE,
  PaymentType.TICKET,
  PaymentType.INTERCESSOR_OFFERING,
] as const;
export type FeePaymentType = (typeof FEE_PAYMENT_TYPES)[number];

export function isFeePaymentType(t: unknown): t is FeePaymentType {
  return (FEE_PAYMENT_TYPES as readonly unknown[]).includes(t);
}

/** Taux (en %) des offrandes aux intercesseurs tant que le pays n'en définit pas. */
export const DEFAULT_OFFERING_FEE_RATE = 5;

/** Plafond des taux saisissables par le Super Admin (en %). */
export const MAX_SERVICE_FEE_RATE = 50;

interface NumLike {
  toString(): string;
}
const num = (v: NumLike | number | null | undefined): number =>
  v === null || v === undefined ? 0 : Number(v);

/**
 * Taux du pays (en %) pour un type de paiement. Avec FINEOPAY_PSP le canal est connu avant le
 * paiement : un canal « carte » utilise les taux carte du pays ; sans canal (ou Mobile Money, ou
 * FINEOPAY_LINK) ce sont les taux habituels.
 */
export function serviceFeeRateFor(
  type: FeePaymentType,
  country: {
    seedServiceFeeRate: NumLike | number;
    shopServiceFeeRate: NumLike | number;
    ticketServiceFeeRate: NumLike | number;
    offeringServiceFeeRate?: NumLike | number | null;
    cardSeedServiceFeeRate?: NumLike | number | null;
    cardShopServiceFeeRate?: NumLike | number | null;
    cardTicketServiceFeeRate?: NumLike | number | null;
    cardOfferingServiceFeeRate?: NumLike | number | null;
  },
  channelType?: 'mobile_money' | 'card' | null,
): number {
  const card = channelType === 'card';
  switch (type) {
    case PaymentType.SEED:
      return num(
        (card ? country.cardSeedServiceFeeRate : undefined) ??
          country.seedServiceFeeRate,
      );
    case PaymentType.PURCHASE:
      return num(
        (card ? country.cardShopServiceFeeRate : undefined) ??
          country.shopServiceFeeRate,
      );
    case PaymentType.TICKET:
      return num(
        (card ? country.cardTicketServiceFeeRate : undefined) ??
          country.ticketServiceFeeRate,
      );
    case PaymentType.INTERCESSOR_OFFERING:
      // Taux « offrande » du pays ; 5 % tant qu'il n'est pas réglé
      return num(
        (card ? country.cardOfferingServiceFeeRate : undefined) ??
          country.offeringServiceFeeRate ??
          DEFAULT_OFFERING_FEE_RATE,
      );
  }
}

/** Qui paie les frais pour un type de paiement (choix du ministère ; le fidèle par défaut). */
export function feeBearerFor(
  type: FeePaymentType,
  org: {
    seedFeeBearer?: ServiceFeeBearer | null;
    shopFeeBearer?: ServiceFeeBearer | null;
    ticketFeeBearer?: ServiceFeeBearer | null;
  },
): ServiceFeeBearer {
  // Offrande à un intercesseur : toujours le fidèle (pas de choix, l'intercesseur reçoit le montant en entier)
  if (type === PaymentType.INTERCESSOR_OFFERING) return ServiceFeeBearer.PAYER;
  const v =
    type === PaymentType.SEED
      ? org.seedFeeBearer
      : type === PaymentType.PURCHASE
        ? org.shopFeeBearer
        : org.ticketFeeBearer;
  return v ?? ServiceFeeBearer.PAYER;
}

export interface ServiceFee {
  /** Taux appliqué, en % */
  rate: number;
  bearer: ServiceFeeBearer;
  /** Prix (semence, article, billet) */
  price: number;
  /** Frais de service (FA) */
  serviceFee: number;
  /** Montant à payer par le fidèle = montant envoyé à FineoPay */
  total: number;
  /** Montant reçu par l'église */
  net: number;
}

/**
 * Mode PAYER (le fidèle paie les frais FineoPay sur la page FineoPay) : aucun frais de service
 * Eclesify, quels que soient les taux du pays et le choix du ministère. Prix = total = net église.
 */
export function noServiceFee(price: number): ServiceFee {
  return {
    rate: 0,
    bearer: ServiceFeeBearer.PAYER,
    price,
    serviceFee: 0,
    total: price,
    net: price,
  };
}

/** Mode des frais FineoPay d'un pays ; PAYER par défaut (état réel du compte actuel). */
export function providerFeesModeOf(country: {
  providerFeesPaidBy?: ProviderFeesPaidBy | null;
}): ProviderFeesPaidBy {
  return country.providerFeesPaidBy ?? ProviderFeesPaidBy.PAYER;
}

/**
 * Calcul en unités mineures entières (pas de dérive des flottants) : un FA de 500,00000000001
 * ne doit jamais être arrondi à 501.
 */
export function computeServiceFee(input: {
  price: number;
  ratePercent: number | null | undefined;
  bearer: ServiceFeeBearer;
  decimals: number;
}): ServiceFee {
  const { price, bearer, decimals } = input;
  const f = 10 ** decimals;
  const rate =
    input.ratePercent && input.ratePercent > 0 ? input.ratePercent : 0;
  const priceMinor = Math.round(price * f);
  const rateHundredths = Math.round(rate * 100);
  // plafond de priceMinor × rate / 100 = priceMinor × rateHundredths / 10 000
  const feeMinor = Math.floor((priceMinor * rateHundredths + 9999) / 10000);
  const serviceFee = feeMinor / f;
  const payer = bearer === ServiceFeeBearer.PAYER;
  return {
    rate,
    bearer,
    price,
    serviceFee,
    total: payer ? (priceMinor + feeMinor) / f : price,
    net: payer ? price : (priceMinor - feeMinor) / f,
  };
}

/** Part FineoPay (FAF) estimée : taux estimé du pays sur le montant payé, plafonnée au FA. */
export function estimateProviderFee(input: {
  total: number;
  providerRatePercent: number | null | undefined;
  serviceFee: number;
  decimals: number;
}): number {
  const rate = input.providerRatePercent ?? 0;
  if (rate <= 0 || input.serviceFee <= 0) return 0;
  const f = 10 ** input.decimals;
  const est = Math.round(((input.total * rate) / 100) * f) / f;
  return Math.min(est, input.serviceFee);
}

export interface WithdrawalFee {
  /** Taux appliqué, en % */
  rate: number;
  /** Montant retiré (réservé en entier) */
  amount: number;
  /** Frais de retrait, à la charge du ministère */
  fee: number;
  /** Net versé au ministère = montant − frais */
  net: number;
}

/**
 * Frais de retrait = montant × taux du pays, arrondi au franc SUPÉRIEUR (entiers en unités
 * mineures, comme computeServiceFee) et déduit du montant retiré.
 */
export function computeWithdrawalFee(input: {
  amount: number;
  ratePercent: number | null | undefined;
  decimals: number;
}): WithdrawalFee {
  const f = 10 ** input.decimals;
  const rate =
    input.ratePercent && input.ratePercent > 0 ? input.ratePercent : 0;
  const amountMinor = Math.round(input.amount * f);
  const rateHundredths = Math.round(rate * 100);
  const feeMinor = Math.floor((amountMinor * rateHundredths + 9999) / 10000);
  return {
    rate,
    amount: input.amount,
    fee: feeMinor / f,
    net: (amountMinor - feeMinor) / f,
  };
}

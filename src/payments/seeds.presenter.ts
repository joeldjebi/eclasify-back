import { Prisma } from '../generated/prisma/client';

export const SEED_INCLUDE = {
  country: { select: { currencySymbol: true } },
  branch: {
    select: {
      id: true,
      name: true,
      organization: { select: { id: true, name: true, slug: true } },
    },
  },
  teaching: { select: { id: true, title: true } },
  live: { select: { id: true, title: true } },
  payer: { select: { firstName: true, lastName: true } },
} satisfies Prisma.PaymentInclude;

export type SeedRow = Prisma.PaymentGetPayload<{
  include: typeof SEED_INCLUDE;
}>;

export interface SeedView {
  id: string;
  reference: string;
  status: string;
  /** Prix de la semence (hors frais de service) */
  amount: number;
  /** Prix de la semence (même valeur que `amount`) */
  price: number;
  /** Frais de service (0 pour un ancien paiement) */
  serviceFee: number;
  serviceFeeRate: number | null;
  /** Montant à payer / payé par le fidèle (= montant envoyé à FineoPay) */
  total: number;
  /** Montant reçu par l'église */
  netAmount: number;
  /** Qui paie les frais : PAYER (le fidèle), ORGANIZATION (le ministère) ; null pour un ancien paiement */
  feeBearer: 'PAYER' | 'ORGANIZATION' | null;
  /** true si le fidèle paie les frais FineoPay sur la page de paiement (aucun frais de service Eclesify) */
  providerFeesPaidByPayer: boolean;
  currencyCode: string;
  currencySymbol: string;
  message: string | null;
  createdAt: Date;
  paidAt: Date | null;
  expiresAt: Date | null;
  /** Page de paiement, tant que le paiement est en attente */
  paymentUrl: string | null;
  /** Agrégateur qui traite ce paiement : FINEOPAY_LINK ou FINEOPAY_PSP */
  provider: string;
  /** Canal choisi (FINEOPAY_PSP), sinon null */
  channel: string | null;
  /** FINEOPAY_PSP sans page de paiement : [{ method, data }] à montrer au fidèle, tant que le paiement est en attente */
  validationData: { method: string; data: string }[] | null;
  target: {
    type: 'TEACHING' | 'LIVE' | 'ORGANIZATION';
    id: string;
    title: string;
  };
  organization: { id: string; name: string };
  branch: { id: string; name: string };
  receipt: {
    number: string;
    issuedAt: Date;
    /** Montant payé par le fidèle (total) */
    amount: number;
    price: number;
    serviceFee: number;
    currencyCode: string;
    currencySymbol: string;
    organization: string;
    branch: string;
    target: string;
  } | null;
}

/** Vue d'une semence pour le fidèle (aucune donnée du prestataire de paiement). */
export function presentSeed(p: SeedRow): SeedView {
  // Une semence a toujours une branche (seules les offrandes aux intercesseurs n'en ont pas)
  const branch = p.branch!;
  const org = branch.organization;
  const target = p.teaching
    ? { type: 'TEACHING' as const, id: p.teaching.id, title: p.teaching.title }
    : p.live
      ? { type: 'LIVE' as const, id: p.live.id, title: p.live.title }
      : { type: 'ORGANIZATION' as const, id: org.id, title: org.name };
  const amount = Number(p.amount);
  const serviceFee = Number(p.serviceFeeAmount ?? 0);
  const total = p.totalAmount === null ? amount : Number(p.totalAmount);
  const succeeded = p.status === 'SUCCEEDED' && p.receiptNumber;
  return {
    id: p.id,
    reference: p.reference,
    status: p.status,
    amount,
    price: amount,
    serviceFee,
    serviceFeeRate: p.serviceFeeRate === null ? null : Number(p.serviceFeeRate),
    total,
    netAmount: Number(p.netAmount ?? amount),
    feeBearer: p.feeBearer,
    providerFeesPaidByPayer: p.providerFeesPaidBy === 'PAYER',
    currencyCode: p.currencyCode,
    currencySymbol: p.country.currencySymbol,
    message: p.message,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
    expiresAt: p.expiresAt,
    paymentUrl:
      p.status === 'PENDING' || p.status === 'INITIATED' ? p.checkoutUrl : null,
    provider: p.provider,
    channel: p.channel,
    validationData:
      p.status === 'PENDING' || p.status === 'INITIATED'
        ? ((p.validationData as { method: string; data: string }[] | null) ??
          null)
        : null,
    target,
    organization: { id: org.id, name: org.name },
    branch: { id: branch.id, name: branch.name },
    receipt: succeeded
      ? {
          number: p.receiptNumber!,
          issuedAt: p.paidAt ?? p.updatedAt,
          amount: total,
          price: amount,
          serviceFee,
          currencyCode: p.currencyCode,
          currencySymbol: p.country.currencySymbol,
          organization: org.name,
          branch: branch.name,
          target: target.title,
        }
      : null,
  };
}

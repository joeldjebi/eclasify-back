import { Prisma } from '../generated/prisma/client';

/**
 * Fragments SQL partagés par le bilan financier et les transactions du Super Admin.
 * Alias : p = payments, w = withdrawals, wl = wallets, le = ledger_entries.
 */

/** Paiements encaissés : réussis (ou remboursés ensuite), donc avec une date de paiement. */
export const PAID_PAYMENT = Prisma.sql`p.status::text IN ('SUCCEEDED', 'REFUNDED') AND p.paid_at IS NOT NULL`;

/** Montant payé par le fidèle (prix + frais de service si les frais lui sont facturés). */
export const PAYMENT_TOTAL = Prisma.sql`COALESCE(p.total_amount, p.amount)`;

/**
 * Frais perçus par Eclesify sur le paiement : frais de service (FA) des paiements récents, ancienne
 * commission des paiements d'avant ; 0 quand les frais FineoPay sont payés par le fidèle (aucun frais
 * de service Eclesify).
 */
export const PAYMENT_FEE = Prisma.sql`(CASE
  WHEN p.provider_fees_paid_by::text = 'PAYER' THEN 0
  WHEN p.service_fee_amount IS NOT NULL THEN p.service_fee_amount
  ELSE COALESCE(p.commission_amount, 0) END)`;

/** Part de l'église (net) : prix moins les frais qu'elle supporte (ancienne commission comprise). */
export const PAYMENT_NET = Prisma.sql`(CASE
  WHEN p.provider_fees_paid_by::text = 'PAYER' THEN COALESCE(p.net_amount, p.amount)
  ELSE COALESCE(p.net_amount, p.amount - COALESCE(p.commission_amount, 0)) END)`;

/** Frais FineoPay estimés / rapportés, comptés seulement quand ils sont inclus dans le montant payé. */
export const PROVIDER_EST = Prisma.sql`(CASE WHEN p.provider_fees_paid_by::text = 'PAYER' THEN 0 ELSE COALESCE(p.provider_fee_estimate, 0) END)`;
export const PROVIDER_REP = Prisma.sql`(CASE WHEN p.provider_fees_paid_by::text = 'PAYER' THEN 0 ELSE COALESCE(p.provider_fee_reported, 0) END)`;
/** Frais FineoPay retenus : rapportés s'ils existent, sinon estimés. */
export const PROVIDER_BEST = Prisma.sql`(CASE WHEN p.provider_fees_paid_by::text = 'PAYER' THEN 0 ELSE COALESCE(p.provider_fee_reported, p.provider_fee_estimate, 0) END)`;

/** Les frais sont payés par le fidèle (nouveau paiement) ou par le ministère (ORGANIZATION / ancienne commission). */
export const FEE_BY_PAYER = Prisma.sql`(CASE WHEN p.fee_bearer::text = 'PAYER' AND p.service_fee_amount IS NOT NULL THEN ${PAYMENT_FEE} ELSE 0 END)`;
export const FEE_BY_MINISTRY = Prisma.sql`(${PAYMENT_FEE} - ${FEE_BY_PAYER})`;

/** Date de versement d'un retrait payé (ou de libération de la réserve d'un retrait clos). */
export const WITHDRAWAL_RELEASE = Prisma.sql`COALESCE(w.paid_at, w.closed_at, w.updated_at)`;
export const ACTIVE_WD = Prisma.sql`w.status::text IN ('REQUESTED', 'APPROVED', 'PROCESSING')`;

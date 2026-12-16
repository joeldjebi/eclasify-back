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
  amount: number;
  currencyCode: string;
  currencySymbol: string;
  message: string | null;
  createdAt: Date;
  paidAt: Date | null;
  expiresAt: Date | null;
  /** Page de paiement, tant que le paiement est en attente */
  paymentUrl: string | null;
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
    amount: number;
    currencyCode: string;
    currencySymbol: string;
    organization: string;
    branch: string;
    target: string;
  } | null;
}

/** Vue d'une semence pour le fidèle (aucune donnée du prestataire de paiement). */
export function presentSeed(p: SeedRow): SeedView {
  const org = p.branch.organization;
  const target = p.teaching
    ? { type: 'TEACHING' as const, id: p.teaching.id, title: p.teaching.title }
    : p.live
      ? { type: 'LIVE' as const, id: p.live.id, title: p.live.title }
      : { type: 'ORGANIZATION' as const, id: org.id, title: org.name };
  const amount = Number(p.amount);
  const succeeded = p.status === 'SUCCEEDED' && p.receiptNumber;
  return {
    id: p.id,
    reference: p.reference,
    status: p.status,
    amount,
    currencyCode: p.currencyCode,
    currencySymbol: p.country.currencySymbol,
    message: p.message,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
    expiresAt: p.expiresAt,
    paymentUrl:
      p.status === 'PENDING' || p.status === 'INITIATED' ? p.checkoutUrl : null,
    target,
    organization: { id: org.id, name: org.name },
    branch: { id: p.branch.id, name: p.branch.name },
    receipt: succeeded
      ? {
          number: p.receiptNumber!,
          issuedAt: p.paidAt ?? p.updatedAt,
          amount,
          currencyCode: p.currencyCode,
          currencySymbol: p.country.currencySymbol,
          organization: org.name,
          branch: p.branch.name,
          target: target.title,
        }
      : null,
  };
}

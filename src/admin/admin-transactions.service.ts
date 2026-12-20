import { Injectable, NotFoundException } from '@nestjs/common';
import { searchWords } from '../common/dto/sort-query';
import { Prisma } from '../generated/prisma/client';
import { dayEnd } from '../payments/withdrawal-rules';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminTransactionFiltersDto,
  AdminTransactionListQueryDto,
  AdminTransactionStatsQueryDto,
  TRANSACTION_TYPES,
} from './dto/finance.dto';
import {
  PAID_PAYMENT,
  PAYMENT_FEE,
  PAYMENT_NET,
  PAYMENT_TOTAL,
} from './finance-sql';

/**
 * Transactions (semences, achats boutique, billets) de tous les ministères : liste paginée,
 * statistiques et détail d'un paiement. Les filtres sont écrits une seule fois en SQL et servent à
 * la liste, au total et aux statistiques.
 */

const FROM = Prisma.sql`
  FROM payments p
  LEFT JOIN branches b ON b.id = p.branch_id
  LEFT JOIN organizations o ON o.id = b.organization_id
  LEFT JOIN intercessor_profiles ip ON ip.id = p.intercessor_id
  JOIN countries c ON c.id = p.country_id
  LEFT JOIN users u ON u.id = p.payer_id
  LEFT JOIN orders ord ON ord.payment_id = p.id
  LEFT JOIN country_payment_methods pm ON pm.id = p.payment_method_id`;

const SORTS: Record<string, Prisma.Sql> = {
  createdAt: Prisma.sql`p.created_at`,
  amount: Prisma.sql`p.amount`,
  total: Prisma.sql`COALESCE(p.total_amount, p.amount)`,
  status: Prisma.sql`p.status::text`,
  type: Prisma.sql`p.type::text`,
  organization: Prisma.sql`o.name`,
};

const likeOf = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Statuts d'une tentative terminée (hors paiements encore en cours). */
const CONCLUDED = Prisma.sql`p.status::text IN ('SUCCEEDED', 'REFUNDED', 'FAILED', 'EXPIRED')`;

function conditions(
  f: AdminTransactionFiltersDto,
  withStatus: boolean,
): Prisma.Sql {
  const c: Prisma.Sql[] = [];
  c.push(
    f.type
      ? Prisma.sql`p.type::text = ${f.type}`
      : Prisma.sql`p.type::text IN (${Prisma.join([...TRANSACTION_TYPES])})`,
  );
  if (withStatus && f.status) c.push(Prisma.sql`p.status::text = ${f.status}`);
  if (f.organizationId) c.push(Prisma.sql`o.id = ${f.organizationId}::uuid`);
  if (f.country) c.push(Prisma.sql`c.iso2 = ${f.country.toUpperCase()}`);
  if (f.method) c.push(Prisma.sql`pm.code = ${f.method}`);
  if (f.from) c.push(Prisma.sql`p.created_at >= ${new Date(f.from)}`);
  if (f.to) c.push(Prisma.sql`p.created_at < ${dayEnd(f.to)}`);
  for (const w of searchWords(f.q)) {
    const l = likeOf(w);
    c.push(Prisma.sql`(
      p.reference ILIKE ${l} OR p.receipt_number ILIKE ${l} OR p.provider_reference ILIKE ${l}
      OR ord.number ILIKE ${l} OR p.payer_phone ILIKE ${l} OR u.phone ILIKE ${l}
      OR u.email ILIKE ${l} OR u.first_name ILIKE ${l} OR u.last_name ILIKE ${l}
      OR (COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) ILIKE ${l}
      OR ip.display_name ILIKE ${l})`);
  }
  return Prisma.sql`WHERE ${Prisma.join(c, ' AND ')}`;
}

const personName = (
  u: { firstName: string | null; lastName: string | null } | null,
) =>
  u ? [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || null : null;

const num = (v: Prisma.Decimal | null | undefined) =>
  v === null || v === undefined ? null : Number(v);

/** Frais de service effectivement dus (0 quand le fidèle a payé les frais FineoPay). */
function effectiveFee(p: {
  providerFeesPaidBy: string | null;
  serviceFeeAmount: Prisma.Decimal | null;
  commissionAmount: Prisma.Decimal | null;
}): number {
  if (p.providerFeesPaidBy === 'PAYER') return 0;
  return Number(p.serviceFeeAmount ?? p.commissionAmount ?? 0);
}

/** Clés du `providerPayload` qui peuvent sortir (liste blanche, jamais de données de carte). */
const PAYLOAD_KEYS = [
  'status',
  'amount',
  'fees',
  'currency',
  'transactionId',
  'reason',
] as const;

export function safePayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const src = payload as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of PAYLOAD_KEYS) {
    const v = src[k];
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
      out[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    }
  }
  return out;
}

const listSelect = {
  id: true,
  reference: true,
  type: true,
  status: true,
  amount: true,
  totalAmount: true,
  netAmount: true,
  serviceFeeAmount: true,
  commissionAmount: true,
  providerFeesPaidBy: true,
  currencyCode: true,
  receiptNumber: true,
  payerPhone: true,
  createdAt: true,
  paidAt: true,
  country: { select: { iso2: true } },
  // Branche bénéficiaire (NULL pour une offrande à un intercesseur)
  branch: {
    select: {
      id: true,
      name: true,
      organization: { select: { id: true, name: true } },
    },
  },
  intercessor: { select: { id: true, displayName: true } },
  payer: {
    select: { id: true, firstName: true, lastName: true, phone: true },
  },
  paymentMethod: { select: { code: true, name: true, type: true } },
  teaching: { select: { id: true, title: true } },
  live: { select: { id: true, title: true } },
  order: {
    select: {
      id: true,
      number: true,
      items: { select: { productTitle: true, quantity: true } },
    },
  },
} satisfies Prisma.PaymentSelect;

type ListRow = Prisma.PaymentGetPayload<{ select: typeof listSelect }>;

function target(p: ListRow) {
  if (p.intercessor) {
    return {
      kind: 'INTERCESSOR' as const,
      id: p.intercessor.id,
      title: p.intercessor.displayName,
      quantity: null,
    };
  }
  if (p.order) {
    const items = p.order.items;
    const quantity = items.reduce((n, i) => n + i.quantity, 0);
    const first = items[0]?.productTitle ?? 'Commande';
    return {
      kind: 'PRODUCTS' as const,
      id: p.order.id,
      title:
        items.length > 1 ? `${first} + ${items.length - 1} autre(s)` : first,
      quantity,
    };
  }
  if (p.teaching) {
    return {
      kind: 'TEACHING' as const,
      id: p.teaching.id,
      title: p.teaching.title,
      quantity: null,
    };
  }
  if (p.live) {
    return {
      kind: 'LIVE' as const,
      id: p.live.id,
      title: p.live.title,
      quantity: null,
    };
  }
  return { kind: 'NONE' as const, id: null, title: null, quantity: null };
}

function presentRow(p: ListRow) {
  const amount = Number(p.amount);
  return {
    id: p.id,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
    type: p.type,
    status: p.status,
    reference: p.reference,
    receiptNumber: p.receiptNumber,
    orderNumber: p.order?.number ?? null,
    currencyCode: p.currencyCode,
    country: p.country.iso2,
    // Offrande à un intercesseur : ni église ni branche, le bénéficiaire est l'intercesseur
    organization: p.branch?.organization ?? null,
    branch: p.branch ? { id: p.branch.id, name: p.branch.name } : null,
    intercessor: p.intercessor,
    beneficiary: p.intercessor
      ? {
          kind: 'INTERCESSOR' as const,
          id: p.intercessor.id,
          name: p.intercessor.displayName,
        }
      : {
          kind: 'ORGANIZATION' as const,
          id: p.branch?.organization.id ?? null,
          name: p.branch?.organization.name ?? null,
        },
    payer: p.payer
      ? {
          id: p.payer.id,
          name: personName(p.payer) ?? 'Sans nom',
          phone: p.payer.phone ?? p.payerPhone,
        }
      : p.payerPhone
        ? { id: null, name: null, phone: p.payerPhone }
        : null,
    target: target(p),
    amount,
    serviceFee: effectiveFee(p),
    total: Number(p.totalAmount ?? amount),
    net: Number(p.netAmount ?? amount),
    paymentMethod: p.paymentMethod,
  };
}

interface TypeStatRow {
  currency: string;
  type: string;
  attempted: number;
  succeeded: number;
  failed: number;
  price: number;
  fee: number;
  total: number;
  net: number;
  payers: number;
}

@Injectable()
export class AdminTransactionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: AdminTransactionListQueryDto) {
    const where = conditions(q, true);
    const dir = q.order === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const sort = SORTS[q.sort ?? 'createdAt'] ?? SORTS.createdAt;
    const [ids, count] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT p.id::text AS id ${FROM} ${where}
        ORDER BY ${sort} ${dir}, p.id ASC
        LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n ${FROM} ${where}`,
    ]);
    const rows = ids.length
      ? await this.prisma.payment.findMany({
          where: { id: { in: ids.map((r) => r.id) } },
          select: listSelect,
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      items: ids.flatMap(({ id }) => {
        const r = byId.get(id);
        return r ? [presentRow(r)] : [];
      }),
      total: count[0]?.n ?? 0,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Statistiques : mêmes filtres que la liste, sauf le statut (le taux de réussite a besoin de tous). */
  async stats(q: AdminTransactionStatsQueryDto) {
    const where = conditions(q, false);
    const paid = Prisma.sql`${PAID_PAYMENT}`;
    const bucket = this.bucketOf(q);
    const unit = Prisma.raw(`'${bucket}'`);

    const [byType, byStatus, series, ministries, teachings, products] =
      await Promise.all([
        this.prisma.$queryRaw<TypeStatRow[]>`
          SELECT p.currency_code AS currency, p.type::text AS type,
            (COUNT(*) FILTER (WHERE ${CONCLUDED}))::int AS attempted,
            (COUNT(*) FILTER (WHERE ${paid}))::int AS succeeded,
            (COUNT(*) FILTER (WHERE p.status::text IN ('FAILED', 'EXPIRED')))::int AS failed,
            COALESCE(SUM(p.amount) FILTER (WHERE ${paid}), 0)::float8 AS price,
            COALESCE(SUM(${PAYMENT_FEE}) FILTER (WHERE ${paid}), 0)::float8 AS fee,
            COALESCE(SUM(${PAYMENT_TOTAL}) FILTER (WHERE ${paid}), 0)::float8 AS total,
            COALESCE(SUM(${PAYMENT_NET}) FILTER (WHERE ${paid}), 0)::float8 AS net,
            (COUNT(DISTINCT COALESCE(p.payer_id::text, p.payer_phone)) FILTER (WHERE ${paid}))::int AS payers
          ${FROM} ${where}
          GROUP BY 1, 2 ORDER BY 1, 2`,
        this.prisma.$queryRaw<
          { currency: string; status: string; count: number; total: number }[]
        >`
          SELECT p.currency_code AS currency, p.status::text AS status, COUNT(*)::int AS count,
            COALESCE(SUM(${PAYMENT_TOTAL}), 0)::float8 AS total
          ${FROM} ${where}
          GROUP BY 1, 2 ORDER BY 1, 2`,
        this.prisma.$queryRaw<
          {
            bucket: string;
            currency: string;
            type: string;
            count: number;
            total: number;
          }[]
        >`
          SELECT to_char(date_trunc(${unit}, p.paid_at), 'YYYY-MM-DD') AS bucket,
            p.currency_code AS currency, p.type::text AS type, COUNT(*)::int AS count,
            COALESCE(SUM(${PAYMENT_TOTAL}), 0)::float8 AS total
          ${FROM} ${where} AND ${paid}
          GROUP BY 1, 2, 3 ORDER BY 1`,
        this.prisma.$queryRaw<
          {
            currency: string;
            id: string;
            name: string;
            count: number;
            price: number;
            total: number;
          }[]
        >`
          SELECT currency, id, name, count, price, total FROM (
            SELECT p.currency_code AS currency, o.id::text AS id, o.name AS name,
              COUNT(*)::int AS count, SUM(p.amount)::float8 AS price,
              SUM(${PAYMENT_TOTAL})::float8 AS total,
              ROW_NUMBER() OVER (PARTITION BY p.currency_code ORDER BY SUM(${PAYMENT_TOTAL}) DESC, o.name) AS rank
            ${FROM} ${where} AND ${paid} AND o.id IS NOT NULL
            GROUP BY p.currency_code, o.id, o.name
          ) t WHERE rank <= 10 ORDER BY currency, rank`,
        this.prisma.$queryRaw<
          {
            currency: string;
            kind: string;
            id: string;
            title: string;
            organization: string;
            count: number;
            price: number;
            total: number;
          }[]
        >`
          SELECT currency, kind, id, title, organization, count, price, total FROM (
            SELECT p.currency_code AS currency,
              (CASE WHEN p.teaching_id IS NOT NULL THEN 'TEACHING' ELSE 'LIVE' END) AS kind,
              COALESCE(p.teaching_id, p.live_id)::text AS id,
              MAX(COALESCE(t.title, ls.title)) AS title, MAX(o.name) AS organization,
              COUNT(*)::int AS count, SUM(p.amount)::float8 AS price,
              SUM(${PAYMENT_TOTAL})::float8 AS total,
              ROW_NUMBER() OVER (PARTITION BY p.currency_code ORDER BY SUM(${PAYMENT_TOTAL}) DESC, COALESCE(p.teaching_id, p.live_id)) AS rank
            ${FROM}
            LEFT JOIN teachings t ON t.id = p.teaching_id
            LEFT JOIN live_streams ls ON ls.id = p.live_id
            ${where} AND ${paid} AND p.type::text = 'SEED'
              AND COALESCE(p.teaching_id, p.live_id) IS NOT NULL
            GROUP BY p.currency_code,
              (CASE WHEN p.teaching_id IS NOT NULL THEN 'TEACHING' ELSE 'LIVE' END),
              COALESCE(p.teaching_id, p.live_id)
          ) x WHERE rank <= 10 ORDER BY currency, rank`,
        this.prisma.$queryRaw<
          {
            currency: string;
            id: string;
            title: string;
            organization: string;
            quantity: number;
            orders: number;
            amount: number;
          }[]
        >`
          SELECT currency, id, title, organization, quantity, orders, amount FROM (
            SELECT p.currency_code AS currency, oi.product_id::text AS id,
              MAX(oi.product_title) AS title, MAX(o.name) AS organization,
              SUM(oi.quantity)::int AS quantity, COUNT(DISTINCT ord.id)::int AS orders,
              SUM(oi.line_total)::float8 AS amount,
              ROW_NUMBER() OVER (PARTITION BY p.currency_code ORDER BY SUM(oi.line_total) DESC, oi.product_id) AS rank
            ${FROM}
            JOIN order_items oi ON oi.order_id = ord.id
            ${where} AND ${paid} AND p.type::text = 'PURCHASE'
            GROUP BY p.currency_code, oi.product_id
          ) x WHERE rank <= 10 ORDER BY currency, rank`,
      ]);

    return {
      bucket,
      byType: byType.map((r) => ({
        ...r,
        successRate: r.attempted > 0 ? r.succeeded / r.attempted : null,
        averageBasket: r.succeeded > 0 ? r.total / r.succeeded : 0,
      })),
      byStatus,
      series,
      topMinistries: ministries,
      topTeachings: teachings,
      topProducts: products,
    };
  }

  /** Pas du graphique : choisi, sinon jour (≤ 45 jours), semaine (≤ 200 jours) ou mois. */
  private bucketOf(q: AdminTransactionStatsQueryDto): 'day' | 'week' | 'month' {
    if (q.bucket) return q.bucket;
    if (!q.from) return 'month';
    const end = q.to ? dayEnd(q.to) : new Date();
    const days = (end.getTime() - new Date(q.from).getTime()) / 86_400_000;
    return days <= 45 ? 'day' : days <= 200 ? 'week' : 'month';
  }

  async detail(id: string) {
    const p = await this.prisma.payment.findUnique({
      where: { id },
      select: {
        ...listSelect,
        providerReference: true,
        providerPayload: true,
        serviceFeeRate: true,
        feeBearer: true,
        commissionRate: true,
        providerFeeRate: true,
        providerFeeEstimate: true,
        providerFeeReported: true,
        failureReason: true,
        message: true,
        expiresAt: true,
        updatedAt: true,
        payer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
          },
        },
        order: {
          select: {
            id: true,
            number: true,
            status: true,
            total: true,
            items: {
              select: {
                productTitle: true,
                variantName: true,
                quantity: true,
                unitPrice: true,
                lineTotal: true,
              },
            },
          },
        },
        ledgerEntries: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            type: true,
            amount: true,
            description: true,
            createdAt: true,
            wallet: {
              select: {
                ownerType: true,
                currencyCode: true,
                branch: { select: { id: true, name: true } },
                intercessor: { select: { id: true, displayName: true } },
              },
            },
          },
        },
      },
    });
    if (!p) throw new NotFoundException('Paiement introuvable.');
    const row = presentRow(p);
    const fee = effectiveFee(p);
    const providerEstimate = num(p.providerFeeEstimate);
    const isLegacy = p.serviceFeeAmount === null;
    const modePayer = p.providerFeesPaidBy === 'PAYER';
    const finalAt = p.status === 'SUCCEEDED' ? p.paidAt : p.updatedAt;
    return {
      ...row,
      providerReference: p.providerReference,
      message: p.message,
      failureReason: p.failureReason,
      expiresAt: p.expiresAt,
      payer: p.payer
        ? {
            id: p.payer.id,
            name: personName(p.payer) ?? 'Sans nom',
            phone: p.payer.phone ?? p.payerPhone,
            email: p.payer.email,
          }
        : row.payer,
      timeline: [
        { step: 'CREATED', at: p.createdAt },
        {
          step: 'PENDING',
          // Aucune date n'est conservée pour le passage en attente de paiement
          at: null,
          reached: p.status !== 'INITIATED',
        },
        ...(['SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED'].includes(p.status)
          ? [{ step: p.status, at: finalAt }]
          : []),
      ],
      amounts: {
        price: Number(p.amount),
        serviceFee: fee,
        serviceFeeRate: num(p.serviceFeeRate),
        feeBearer: p.feeBearer,
        total: Number(p.totalAmount ?? p.amount),
        providerFeesPaidBy: p.providerFeesPaidBy,
        providerFeeRate: num(p.providerFeeRate),
        providerFeeEstimate: modePayer ? null : providerEstimate,
        providerFeeReported: num(p.providerFeeReported),
        // Commission Eclesify estimée = frais de service − part FineoPay estimée
        ecclesifyEstimate:
          modePayer || isLegacy ? null : fee - (providerEstimate ?? 0),
        net: Number(p.netAmount ?? p.amount),
        legacyCommission: isLegacy
          ? {
              rate: num(p.commissionRate),
              amount: num(p.commissionAmount),
            }
          : null,
      },
      providerPayload: safePayload(p.providerPayload),
      order: p.order
        ? {
            id: p.order.id,
            number: p.order.number,
            status: p.order.status,
            total: Number(p.order.total),
            items: p.order.items.map((i) => ({
              productTitle: i.productTitle,
              variantName: i.variantName,
              quantity: i.quantity,
              unitPrice: Number(i.unitPrice),
              lineTotal: Number(i.lineTotal),
            })),
          }
        : null,
      ledgerEntries: p.ledgerEntries.map((e) => ({
        id: e.id,
        type: e.type,
        amount: Number(e.amount),
        description: e.description,
        createdAt: e.createdAt,
        wallet: {
          ownerType: e.wallet.ownerType,
          currencyCode: e.wallet.currencyCode,
          branch: e.wallet.branch,
          intercessor: e.wallet.intercessor,
        },
      })),
    };
  }
}

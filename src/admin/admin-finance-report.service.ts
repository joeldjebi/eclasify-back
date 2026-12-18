import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdminFinanceReportQueryDto } from './dto/finance.dto';
import {
  ACTIVE_WD,
  FEE_BY_MINISTRY,
  FEE_BY_PAYER,
  PAID_PAYMENT,
  PAYMENT_FEE,
  PAYMENT_NET,
  PAYMENT_TOTAL,
  PROVIDER_BEST,
  PROVIDER_EST,
  PROVIDER_REP,
  WITHDRAWAL_RELEASE,
} from './finance-sql';

/**
 * Bilan financier du Super Admin, par devise (jamais deux devises additionnées).
 *
 * Tout est agrégé en SQL à partir des paiements (encaissements) et du registre (soldes, frais de
 * retrait, remboursements, ajustements) ; aucune ligne n'est chargée en mémoire.
 *
 * Formules (période [début, fin[, dates en UTC) :
 *  - encaissé = Σ montant payé par les fidèles (total = prix + frais de service si le fidèle les paie)
 *    des paiements réussis dont la date de paiement tombe dans la période ;
 *  - part des ministères = Σ net église ; frais de service Eclesify (FA) = Σ FA (ou ancienne commission) ;
 *  - FineoPay estimé = Σ frais estimés (taux du pays) ; rapporté = Σ frais renvoyés par FineoPay ;
 *  - commission Eclesify estimée = FA − FineoPay estimé (rapportée : FA − rapporté, ou estimé à défaut) ;
 *    ces quatre parts (ministères + FineoPay + Eclesify) refont l'encaissé ;
 *  - retraits versés = net versé (montant − frais) des retraits payés dans la période ; frais de retrait
 *    encaissés = écritures de frais de retrait du registre ; remboursements / ajustements = écritures du registre ;
 *  - les offrandes aux intercesseurs (type INTERCESSOR_OFFERING) sont encaissées comme les autres paiements
 *    mais leur part nette va aux intercesseurs (split.intercessors), pas aux ministères ;
 *  - soldes à la fin : fonds des ministères = Σ registre des portefeuilles BRANCH + montants réservés par
 *    les retraits en cours à cette date ; fonds des intercesseurs = Σ registre INTERCESSOR + réserves de leurs
 *    retraits ; portefeuille PLATFORM = Σ registre PLATFORM ;
 *  - écart de contrôle (cumulé jusqu'à la fin) = encaissé − retraits versés + autres écritures
 *    − (fonds des ministères + fonds des intercesseurs + portefeuille PLATFORM) : doit valoir 0.
 */

const MONTHS = 12;

/** Type d'écriture du registre regroupant les autres mouvements (hors paiements et retraits). */
const OTHER_KINDS = [
  'REFUND',
  'ADJUSTMENT',
  'PARENT_SHARE_IN',
  'PARENT_SHARE_OUT',
];

interface PaymentRow {
  currency: string;
  type: string;
  bucket: string | null;
  count: number;
  price: number;
  total: number;
  fee: number;
  feePayer: number;
  feeMinistry: number;
  net: number;
  provEst: number;
  provRep: number;
  provRepCount: number;
  provBest: number;
}
interface WithdrawalPaidRow {
  currency: string;
  bucket: string | null;
  count: number;
  gross: number;
  fees: number;
  net: number;
}
interface LedgerRow {
  currency: string;
  bucket: string | null;
  owner: string;
  kind: string;
  amount: number;
}
interface ReservedDeltaRow {
  currency: string;
  bucket: string;
  owner: string;
  amount: number;
}
interface AsOfLedgerRow {
  currency: string;
  owner: string;
  total: number;
  available: number;
  other: number;
}
interface AsOfPaymentRow {
  currency: string;
  inflow: number;
  provEst: number;
}
interface AsOfWithdrawalRow {
  currency: string;
  paidNet: number;
  reserved: number;
  reservedIntercessor: number;
  reservedCount: number;
}

export interface AsOf {
  branchLedger: number;
  branchAvailable: number;
  intercessorLedger: number;
  intercessorAvailable: number;
  platformLedger: number;
  other: number;
  inflow: number;
  providerEstimated: number;
  paidNet: number;
  reserved: number;
  /** Part de `reserved` qui concerne les portefeuilles des intercesseurs */
  reservedIntercessor: number;
  reservedCount: number;
}
const emptyAsOf = (): AsOf => ({
  branchLedger: 0,
  branchAvailable: 0,
  intercessorLedger: 0,
  intercessorAvailable: 0,
  platformLedger: 0,
  other: 0,
  inflow: 0,
  providerEstimated: 0,
  paidNet: 0,
  reserved: 0,
  reservedIntercessor: 0,
  reservedCount: 0,
});

export type TypeKey =
  'SEED' | 'PURCHASE' | 'TICKET' | 'INTERCESSOR_OFFERING' | 'OTHER';
const typeKey = (t: string): TypeKey =>
  t === 'SEED' ||
  t === 'PURCHASE' ||
  t === 'TICKET' ||
  t === 'INTERCESSOR_OFFERING'
    ? t
    : 'OTHER';

export interface TypeFigures {
  count: number;
  price: number;
  serviceFee: number;
  total: number;
}
export interface Figures {
  inflows: {
    count: number;
    price: number;
    /** Frais facturés en plus du prix aux fidèles */
    payerFees: number;
    total: number;
    byType: Record<TypeKey, TypeFigures>;
  };
  split: {
    ministries: number;
    /** Part nette des offrandes, reçue par les intercesseurs */
    intercessors: number;
    serviceFee: number;
    serviceFeeByPayers: number;
    serviceFeeByMinistries: number;
    providerEstimated: number;
    providerReported: number;
    providerReportedCount: number;
    ecclesifyEstimated: number;
    ecclesifyReported: number;
    withdrawalFees: number;
  };
  outflows: {
    withdrawalsPaid: {
      count: number;
      gross: number;
      fees: number;
      net: number;
    };
    refunds: number;
    adjustments: number;
    total: number;
  };
}

const emptyFigures = (): Figures => ({
  inflows: {
    count: 0,
    price: 0,
    payerFees: 0,
    total: 0,
    byType: {
      SEED: { count: 0, price: 0, serviceFee: 0, total: 0 },
      PURCHASE: { count: 0, price: 0, serviceFee: 0, total: 0 },
      TICKET: { count: 0, price: 0, serviceFee: 0, total: 0 },
      INTERCESSOR_OFFERING: { count: 0, price: 0, serviceFee: 0, total: 0 },
      OTHER: { count: 0, price: 0, serviceFee: 0, total: 0 },
    },
  },
  split: {
    ministries: 0,
    intercessors: 0,
    serviceFee: 0,
    serviceFeeByPayers: 0,
    serviceFeeByMinistries: 0,
    providerEstimated: 0,
    providerReported: 0,
    providerReportedCount: 0,
    ecclesifyEstimated: 0,
    ecclesifyReported: 0,
    withdrawalFees: 0,
  },
  outflows: {
    withdrawalsPaid: { count: 0, gross: 0, fees: 0, net: 0 },
    refunds: 0,
    adjustments: 0,
    total: 0,
  },
});

const addMonths = (d: Date, n: number) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const dayStart = (s: string) => {
  const d = new Date(s);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
};

/** Période demandée [début, fin[ : mois en cours en UTC par défaut ; « to » est inclus (jour entier). */
export function resolvePeriod(
  q: { from?: string; to?: string },
  now = new Date(),
): { start: Date; end: Date } {
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const start = q.from ? dayStart(q.from) : monthStart;
  const end = q.to
    ? new Date(dayStart(q.to).getTime() + 86_400_000)
    : q.from
      ? new Date(Math.max(now.getTime(), start.getTime() + 86_400_000))
      : addMonths(monthStart, 1);
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end <= start ||
    end.getTime() - start.getTime() > 3660 * 86_400_000
  ) {
    throw new BadRequestException('La période choisie est invalide.');
  }
  return { start, end };
}

@Injectable()
export class AdminFinanceReportService {
  constructor(private readonly prisma: PrismaService) {}

  /* ───────── requêtes agrégées ───────── */

  private bucketSql(monthly: boolean, column: Prisma.Sql) {
    return monthly
      ? Prisma.sql`to_char(date_trunc('month', ${column}), 'YYYY-MM')`
      : Prisma.sql`NULL::text`;
  }

  private payments(start: Date, end: Date, monthly: boolean) {
    const bucket = this.bucketSql(monthly, Prisma.sql`p.paid_at`);
    return this.prisma.$queryRaw<PaymentRow[]>`
      SELECT p.currency_code AS currency, p.type::text AS type, ${bucket} AS bucket,
        COUNT(*)::int AS count,
        COALESCE(SUM(p.amount), 0)::float8 AS price,
        COALESCE(SUM(${PAYMENT_TOTAL}), 0)::float8 AS total,
        COALESCE(SUM(${PAYMENT_FEE}), 0)::float8 AS fee,
        COALESCE(SUM(${FEE_BY_PAYER}), 0)::float8 AS "feePayer",
        COALESCE(SUM(${FEE_BY_MINISTRY}), 0)::float8 AS "feeMinistry",
        COALESCE(SUM(${PAYMENT_NET}), 0)::float8 AS net,
        COALESCE(SUM(${PROVIDER_EST}), 0)::float8 AS "provEst",
        COALESCE(SUM(${PROVIDER_REP}), 0)::float8 AS "provRep",
        (COUNT(*) FILTER (WHERE p.provider_fee_reported IS NOT NULL AND p.provider_fees_paid_by::text IS DISTINCT FROM 'PAYER'))::int AS "provRepCount",
        COALESCE(SUM(${PROVIDER_BEST}), 0)::float8 AS "provBest"
      FROM payments p
      WHERE ${PAID_PAYMENT} AND p.paid_at >= ${start} AND p.paid_at < ${end}
      GROUP BY 1, 2, 3`;
  }

  private withdrawalsPaid(start: Date, end: Date, monthly: boolean) {
    const bucket = this.bucketSql(monthly, WITHDRAWAL_RELEASE);
    return this.prisma.$queryRaw<WithdrawalPaidRow[]>`
      SELECT wl.currency_code AS currency, ${bucket} AS bucket,
        COUNT(*)::int AS count,
        COALESCE(SUM(w.amount), 0)::float8 AS gross,
        COALESCE(SUM(COALESCE(w.fee_amount, 0)), 0)::float8 AS fees,
        COALESCE(SUM(COALESCE(w.net_amount, w.amount)), 0)::float8 AS net
      FROM withdrawals w JOIN wallets wl ON wl.id = w.wallet_id
      WHERE w.status::text = 'PAID' AND ${WITHDRAWAL_RELEASE} >= ${start} AND ${WITHDRAWAL_RELEASE} < ${end}
      GROUP BY 1, 2`;
  }

  private ledger(start: Date, end: Date, monthly: boolean) {
    const bucket = this.bucketSql(monthly, Prisma.sql`le.created_at`);
    return this.prisma.$queryRaw<LedgerRow[]>`
      SELECT wl.currency_code AS currency, ${bucket} AS bucket, wl.owner_type::text AS owner,
        (CASE WHEN le.type::text = 'PLATFORM_COMMISSION' AND le.withdrawal_id IS NOT NULL
              THEN 'WITHDRAWAL_FEE' ELSE le.type::text END) AS kind,
        COALESCE(SUM(le.amount), 0)::float8 AS amount
      FROM ledger_entries le JOIN wallets wl ON wl.id = le.wallet_id
      WHERE le.created_at >= ${start} AND le.created_at < ${end}
      GROUP BY 1, 2, 3, 4`;
  }

  private reservedDelta(start: Date, end: Date) {
    return this.prisma.$queryRaw<ReservedDeltaRow[]>`
      SELECT currency, bucket, owner, SUM(delta)::float8 AS amount FROM (
        SELECT wl.currency_code AS currency, to_char(date_trunc('month', w.created_at), 'YYYY-MM') AS bucket,
          wl.owner_type::text AS owner, w.amount AS delta
        FROM withdrawals w JOIN wallets wl ON wl.id = w.wallet_id
        WHERE w.created_at >= ${start} AND w.created_at < ${end}
        UNION ALL
        SELECT wl.currency_code, to_char(date_trunc('month', ${WITHDRAWAL_RELEASE}), 'YYYY-MM'),
          wl.owner_type::text, -w.amount
        FROM withdrawals w JOIN wallets wl ON wl.id = w.wallet_id
        WHERE NOT (${ACTIVE_WD}) AND ${WITHDRAWAL_RELEASE} >= ${start} AND ${WITHDRAWAL_RELEASE} < ${end}
          AND w.created_at < ${end}
      ) x GROUP BY 1, 2, 3`;
  }

  /** Cumuls et soldes jusqu'à l'instant `t` (exclu). */
  async asOf(t: Date): Promise<Map<string, AsOf>> {
    const [ledger, pay, wd] = await Promise.all([
      this.prisma.$queryRaw<AsOfLedgerRow[]>`
        SELECT wl.currency_code AS currency, wl.owner_type::text AS owner,
          COALESCE(SUM(le.amount), 0)::float8 AS total,
          COALESCE(SUM(le.amount) FILTER (WHERE le.available_at <= LEAST(${t}::timestamptz, now())), 0)::float8 AS available,
          COALESCE(SUM(le.amount) FILTER (WHERE le.type::text IN ('REFUND', 'ADJUSTMENT', 'PARENT_SHARE_IN', 'PARENT_SHARE_OUT')), 0)::float8 AS other
        FROM ledger_entries le JOIN wallets wl ON wl.id = le.wallet_id
        WHERE le.created_at < ${t}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<AsOfPaymentRow[]>`
        SELECT p.currency_code AS currency,
          COALESCE(SUM(${PAYMENT_TOTAL}), 0)::float8 AS inflow,
          COALESCE(SUM(${PROVIDER_EST}), 0)::float8 AS "provEst"
        FROM payments p WHERE ${PAID_PAYMENT} AND p.paid_at < ${t}
        GROUP BY 1`,
      this.prisma.$queryRaw<AsOfWithdrawalRow[]>`
        SELECT wl.currency_code AS currency,
          COALESCE(SUM(COALESCE(w.net_amount, w.amount)) FILTER (WHERE w.status::text = 'PAID' AND ${WITHDRAWAL_RELEASE} < ${t}), 0)::float8 AS "paidNet",
          COALESCE(SUM(w.amount) FILTER (WHERE w.created_at < ${t}
            AND (${ACTIVE_WD} OR ${WITHDRAWAL_RELEASE} >= ${t})), 0)::float8 AS reserved,
          COALESCE(SUM(w.amount) FILTER (WHERE wl.owner_type::text = 'INTERCESSOR' AND w.created_at < ${t}
            AND (${ACTIVE_WD} OR ${WITHDRAWAL_RELEASE} >= ${t})), 0)::float8 AS "reservedIntercessor",
          (COUNT(*) FILTER (WHERE w.created_at < ${t}
            AND (${ACTIVE_WD} OR ${WITHDRAWAL_RELEASE} >= ${t})))::int AS "reservedCount"
        FROM withdrawals w JOIN wallets wl ON wl.id = w.wallet_id
        GROUP BY 1`,
    ]);
    const out = new Map<string, AsOf>();
    const of = (c: string) => {
      let v = out.get(c);
      if (!v) out.set(c, (v = emptyAsOf()));
      return v;
    };
    for (const r of ledger) {
      const a = of(r.currency);
      a.other += r.other;
      if (r.owner === 'PLATFORM') a.platformLedger += r.total;
      else if (r.owner === 'INTERCESSOR') {
        a.intercessorLedger += r.total;
        a.intercessorAvailable += r.available;
      } else {
        a.branchLedger += r.total;
        a.branchAvailable += r.available;
      }
    }
    for (const r of pay) {
      const a = of(r.currency);
      a.inflow = r.inflow;
      a.providerEstimated = r.provEst;
    }
    for (const r of wd) {
      const a = of(r.currency);
      a.paidNet = r.paidNet;
      a.reserved = r.reserved;
      a.reservedIntercessor = r.reservedIntercessor;
      a.reservedCount = r.reservedCount;
    }
    return out;
  }

  /* ───────── assemblage ───────── */

  /** Chiffres d'une période, par devise ; `monthly` : par mois (clé « AAAA-MM »). */
  private async figures(start: Date, end: Date, monthly: boolean) {
    const [pays, wds, led] = await Promise.all([
      this.payments(start, end, monthly),
      this.withdrawalsPaid(start, end, monthly),
      this.ledger(start, end, monthly),
    ]);
    // clé : devise|bucket
    const map = new Map<
      string,
      Figures & { currency: string; bucket: string }
    >();
    const at = (currency: string, bucket: string | null) => {
      const key = `${currency}|${bucket ?? ''}`;
      let f = map.get(key);
      if (!f) {
        f = { ...emptyFigures(), currency, bucket: bucket ?? '' };
        map.set(key, f);
      }
      return f;
    };
    for (const r of pays) {
      const f = at(r.currency, r.bucket);
      const t = f.inflows.byType[typeKey(r.type)];
      t.count += r.count;
      t.price += r.price;
      t.serviceFee += r.fee;
      t.total += r.total;
      f.inflows.count += r.count;
      f.inflows.price += r.price;
      f.inflows.total += r.total;
      f.inflows.payerFees += r.total - r.price;
      // Une offrande va à un intercesseur : sa part nette n'est pas celle d'un ministère
      if (r.type === 'INTERCESSOR_OFFERING') f.split.intercessors += r.net;
      else f.split.ministries += r.net;
      f.split.serviceFee += r.fee;
      f.split.serviceFeeByPayers += r.feePayer;
      f.split.serviceFeeByMinistries += r.feeMinistry;
      f.split.providerEstimated += r.provEst;
      f.split.providerReported += r.provRep;
      f.split.providerReportedCount += r.provRepCount;
      f.split.ecclesifyEstimated += r.fee - r.provEst;
      f.split.ecclesifyReported += r.fee - r.provBest;
    }
    for (const r of wds) {
      const w = at(r.currency, r.bucket).outflows.withdrawalsPaid;
      w.count += r.count;
      w.gross += r.gross;
      w.fees += r.fees;
      w.net += r.net;
    }
    for (const r of led) {
      const f = at(r.currency, r.bucket);
      if (r.kind === 'WITHDRAWAL_FEE') f.split.withdrawalFees += r.amount;
      else if (r.kind === 'REFUND') f.outflows.refunds -= r.amount;
      else if (r.kind === 'ADJUSTMENT') f.outflows.adjustments += r.amount;
    }
    return { map, led };
  }

  async report(q: AdminFinanceReportQueryDto) {
    const { start, end } = resolvePeriod(q);
    const span = end.getTime() - start.getTime();
    const prevStart = new Date(start.getTime() - span);
    const compare = q.compare === true;
    const lastDay = new Date(end.getTime() - 1);
    const lastMonth = new Date(
      Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), 1),
    );
    const seriesStart = addMonths(lastMonth, -(MONTHS - 1));
    const seriesEnd = addMonths(lastMonth, 1);

    const [
      { map: current },
      previous,
      endState,
      startState,
      { map: monthly, led: monthlyLedger },
      monthlyReserved,
      baseState,
      currencies,
    ] = await Promise.all([
      this.figures(start, end, false),
      compare ? this.figures(prevStart, start, false) : null,
      this.asOf(end),
      compare ? this.asOf(start) : null,
      this.figures(seriesStart, seriesEnd, true),
      this.reservedDelta(seriesStart, seriesEnd),
      this.asOf(seriesStart),
      this.prisma.country.findMany({
        select: {
          currencyCode: true,
          currencySymbol: true,
          currencyDecimals: true,
          isActive: true,
        },
        orderBy: { name: 'asc' },
      }),
    ]);

    const meta = new Map<string, { symbol: string; decimals: number }>();
    for (const c of currencies) {
      if (!meta.has(c.currencyCode)) {
        meta.set(c.currencyCode, {
          symbol: c.currencySymbol,
          decimals: c.currencyDecimals,
        });
      }
    }
    const codes = new Set<string>();
    const collect = (m: Map<string, unknown> | null) =>
      m?.forEach((_v, k) => codes.add(k.split('|')[0]));
    collect(current);
    collect(previous?.map ?? null);
    collect(monthly);
    for (const k of endState.keys()) codes.add(k);
    if (codes.size === 0) {
      for (const c of currencies) if (c.isActive) codes.add(c.currencyCode);
    }
    const wanted = q.currency?.toUpperCase();
    const list = [...codes]
      .filter((c) => !wanted || c === wanted)
      .sort((a, b) => a.localeCompare(b));

    const months: string[] = [];
    for (let i = 0; i < MONTHS; i++)
      months.push(monthOf(addMonths(seriesStart, i)));

    return {
      period: { from: start, to: end },
      previousPeriod: compare ? { from: prevStart, to: start } : null,
      months,
      currencies: list.map((code) => {
        const m = meta.get(code) ?? { symbol: code, decimals: 0 };
        const r = (n: number) => roundTo(n, m.decimals);
        const cur = current.get(`${code}|`) ?? emptyFigures();
        const prev = previous
          ? (previous.map.get(`${code}|`) ?? emptyFigures())
          : null;
        const pending = endState.get(code) ?? emptyAsOf();
        return {
          currencyCode: code,
          currencySymbol: m.symbol,
          currencyDecimals: m.decimals,
          current: finish(cur, pending, r),
          previous: prev
            ? finish(prev, startState?.get(code) ?? emptyAsOf(), r)
            : null,
          balances: balancesOf(endState.get(code) ?? emptyAsOf(), r),
          previousBalances: startState
            ? balancesOf(startState.get(code) ?? emptyAsOf(), r)
            : null,
          control: controlOf(endState.get(code) ?? emptyAsOf(), m.decimals),
          monthly: monthlyRows({
            code,
            months,
            monthly,
            ledger: monthlyLedger,
            reserved: monthlyReserved,
            base: baseState.get(code) ?? emptyAsOf(),
            r,
            decimals: m.decimals,
          }),
        };
      }),
    };
  }
}

const roundTo = (n: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f;
};

/** Arrondit tous les nombres d'un bloc et ajoute les retraits en cours à la fin de la période. */
function finish(f: Figures, asOf: AsOf, r: (n: number) => number) {
  const round = <T>(o: T): T => {
    if (typeof o === 'number') return r(o) as T;
    if (o && typeof o === 'object') {
      return Object.fromEntries(
        Object.entries(o).map(([k, v]) => [
          k,
          k === 'count' || k === 'providerReportedCount' ? v : round(v),
        ]),
      ) as T;
    }
    return o;
  };
  const out = round(f);
  out.outflows.total = r(f.outflows.withdrawalsPaid.net + f.outflows.refunds);
  return {
    ...out,
    outflows: {
      ...out.outflows,
      withdrawalsPending: {
        count: asOf.reservedCount,
        amount: r(asOf.reserved),
      },
    },
  };
}

function balancesOf(a: AsOf, r: (n: number) => number) {
  const providerShare = a.providerEstimated;
  const reservedMinistries = a.reserved - a.reservedIntercessor;
  return {
    ministries: {
      total: r(a.branchLedger + reservedMinistries),
      available: r(a.branchAvailable),
      reserved: r(reservedMinistries),
    },
    // Portefeuilles des intercesseurs (offrandes reçues, retraits en cours compris)
    intercessors: {
      total: r(a.intercessorLedger + a.reservedIntercessor),
      available: r(a.intercessorAvailable),
      reserved: r(a.reservedIntercessor),
    },
    platform: {
      balance: r(a.platformLedger),
      providerShareEstimated: r(providerShare),
      ecclesifyEstimated: r(a.platformLedger - providerShare),
    },
  };
}

function controlOf(a: AsOf, decimals: number) {
  const inflows = a.inflow;
  const outflows = a.paidNet - a.other;
  const balances =
    a.branchLedger + a.intercessorLedger + a.reserved + a.platformLedger;
  const gap = roundTo(inflows - outflows - balances, decimals);
  return {
    inflows: roundTo(inflows, decimals),
    outflows: roundTo(outflows, decimals),
    balances: roundTo(balances, decimals),
    gap,
    ok: Math.abs(gap) < 0.5 / 10 ** decimals,
  };
}

function monthlyRows(a: {
  code: string;
  months: string[];
  monthly: Map<string, Figures & { currency: string; bucket: string }>;
  ledger: LedgerRow[];
  reserved: ReservedDeltaRow[];
  base: AsOf;
  r: (n: number) => number;
  decimals: number;
}) {
  const state = { ...a.base };
  return a.months.map((month) => {
    const f = a.monthly.get(`${a.code}|${month}`) ?? emptyFigures();
    for (const l of a.ledger) {
      if (l.currency !== a.code || l.bucket !== month) continue;
      if (l.owner === 'PLATFORM') state.platformLedger += l.amount;
      else if (l.owner === 'INTERCESSOR') state.intercessorLedger += l.amount;
      else state.branchLedger += l.amount;
      if (OTHER_KINDS.includes(l.kind)) state.other += l.amount;
    }
    for (const d of a.reserved) {
      if (d.currency === a.code && d.bucket === month) {
        state.reserved += d.amount;
        if (d.owner === 'INTERCESSOR') state.reservedIntercessor += d.amount;
      }
    }
    state.inflow += f.inflows.total;
    state.paidNet += f.outflows.withdrawalsPaid.net;
    const control = controlOf(state, a.decimals);
    const r = a.r;
    return {
      month,
      inflows: r(f.inflows.total),
      seed: r(f.inflows.byType.SEED.total),
      purchase: r(f.inflows.byType.PURCHASE.total),
      ticket: r(f.inflows.byType.TICKET.total),
      offering: r(f.inflows.byType.INTERCESSOR_OFFERING.total),
      price: r(f.inflows.price),
      payerFees: r(f.inflows.payerFees),
      serviceFee: r(f.split.serviceFee),
      ministries: r(f.split.ministries),
      intercessors: r(f.split.intercessors),
      providerEstimated: r(f.split.providerEstimated),
      providerReported: r(f.split.providerReported),
      ecclesifyEstimated: r(f.split.ecclesifyEstimated),
      withdrawalFees: r(f.split.withdrawalFees),
      withdrawalsPaid: r(f.outflows.withdrawalsPaid.net),
      refunds: r(f.outflows.refunds),
      adjustments: r(f.outflows.adjustments),
      outflows: r(f.outflows.withdrawalsPaid.net + f.outflows.refunds),
      ministriesBalance: r(
        state.branchLedger + state.reserved - state.reservedIntercessor,
      ),
      ministriesReserved: r(state.reserved - state.reservedIntercessor),
      intercessorsBalance: r(
        state.intercessorLedger + state.reservedIntercessor,
      ),
      platformBalance: r(state.platformLedger),
      gap: control.gap,
    };
  });
}

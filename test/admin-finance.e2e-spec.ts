import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { Prisma } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

/**
 * Transactions et bilan financier du Super Admin. Chaque exécution crée son propre pays et sa propre
 * devise (code aléatoire) : les agrégats ne se mélangent pas avec les autres données de la base de test.
 * Jeu de données cohérent (voir les commentaires) : l'écart de contrôle doit valoir 0.
 */
describe('Transactions et bilan financier — Super Admin (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const D = (n: number) => new Prisma.Decimal(n);
  const letters = () =>
    Array.from({ length: 3 }, () =>
      String.fromCharCode(65 + Math.floor(Math.random() * 26)),
    ).join('');
  const tag = `FIN${Date.now()}`;
  const CUR = letters();
  const CUR2 =
    `${CUR[0]}${CUR[2]}${CUR[1]}` === CUR ? 'QQQ' : `${CUR[1]}${CUR[0]}Q`;
  // « Q… » : jamais un vrai pays de la base (CI, FR)
  const ISO2 = `Q${letters()[0]}`;
  const ISO2B = `${ISO2[1]}${ISO2[0]}` === ISO2 ? 'QX' : `${ISO2[1]}${ISO2[0]}`;

  let superAdmin: string;
  let other: string;
  let org: { id: string; branchId: string; walletId: string };
  let org2: { id: string; branchId: string };
  let platformId: string;
  let methodId: string;
  let payer1: string;
  let payer2: string;
  const ids: Record<string, string> = {};
  let teachingId: string;
  let orderNumber: string;
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  async function country(iso2: string, iso3: string, currency: string) {
    return prisma.country.create({
      data: {
        iso2,
        iso3,
        name: `${tag} ${iso2}`,
        phoneCode: '+999',
        phoneLength: 8,
        currencyCode: currency,
        currencySymbol: currency,
        timezone: 'UTC',
        minAmount: D(100),
        maxAmount: D(1_000_000),
      },
    });
  }
  async function makeOrg(countryId: string, name: string) {
    const o = await prisma.organization.create({
      data: {
        countryId,
        name,
        slug: `${tag}-${randomUUID().slice(0, 6)}`.toLowerCase(),
      },
    });
    const b = await prisma.branch.create({
      data: { organizationId: o.id, name: `${name} Principale` },
    });
    return { id: o.id, branchId: b.id };
  }

  interface PaySeed {
    key: string;
    type?: 'SEED' | 'PURCHASE';
    status?: 'SUCCEEDED' | 'FAILED' | 'PENDING';
    amount: number;
    total?: number;
    net?: number;
    fee?: number | null;
    rate?: number | null;
    bearer?: 'PAYER' | 'ORGANIZATION' | null;
    mode?: 'PAYER' | 'PLATFORM' | null;
    est?: number | null;
    reported?: number | null;
    commission?: number | null;
    payerId?: string | null;
    payload?: Prisma.InputJsonValue;
    currency?: string;
    countryId?: string;
    branchId?: string;
  }
  let countryId: string;
  async function pay(p: PaySeed) {
    const row = await prisma.payment.create({
      data: {
        reference: `${tag}-${p.key}`,
        type: p.type ?? 'SEED',
        status: p.status ?? 'SUCCEEDED',
        amount: D(p.amount),
        currencyCode: p.currency ?? CUR,
        countryId: p.countryId ?? countryId,
        branchId: p.branchId ?? org.branchId,
        payerId: p.payerId ?? null,
        payerPhone: '+2250700000000',
        paymentMethodId: methodId,
        teachingId: (p.type ?? 'SEED') === 'SEED' ? teachingId : null,
        providerReference:
          (p.status ?? 'SUCCEEDED') === 'SUCCEEDED'
            ? `TRX-${tag}-${p.key}`
            : null,
        providerPayload: p.payload,
        totalAmount: p.total === undefined ? D(p.amount) : D(p.total),
        netAmount: p.net === undefined ? D(p.amount) : D(p.net),
        serviceFeeAmount: p.fee === null ? null : D(p.fee ?? 0),
        serviceFeeRate: p.rate === null ? null : D(p.rate ?? 0),
        feeBearer: p.bearer === null ? null : (p.bearer ?? 'PAYER'),
        providerFeesPaidBy: p.mode === undefined ? 'PLATFORM' : p.mode,
        providerFeeEstimate: p.est == null ? null : D(p.est),
        providerFeeReported: p.reported == null ? null : D(p.reported),
        commissionRate: p.commission == null ? null : D(5),
        commissionAmount: p.commission == null ? null : D(p.commission),
        receiptNumber:
          (p.status ?? 'SUCCEEDED') === 'SUCCEEDED'
            ? `RC-${tag}-${p.key}`
            : null,
        failureReason: p.status === 'FAILED' ? 'Solde insuffisant' : null,
        paidAt: (p.status ?? 'SUCCEEDED') === 'SUCCEEDED' ? new Date() : null,
      },
    });
    ids[p.key] = row.id;
    return row;
  }
  const led = (
    walletId: string,
    type: Prisma.LedgerEntryCreateManyInput['type'],
    amount: number,
    extra: Partial<Prisma.LedgerEntryCreateManyInput> = {},
  ) => ({ walletId, type, amount: D(amount), ...extra });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    other = await loginWithOtp(app, randomCiPhone());
    countryId = (await country(ISO2, `${ISO2}X`, CUR)).id;
    const c2 = await country(ISO2B, `${ISO2B}Y`, CUR2);
    org = { ...(await makeOrg(countryId, `${tag} Alpha`)), walletId: '' };
    org2 = await makeOrg(countryId, `${tag} Beta`);
    const orgC2 = await makeOrg(c2.id, `${tag} Gamma`);
    methodId = (
      await prisma.countryPaymentMethod.create({
        data: {
          countryId,
          code: `MM${tag}`,
          name: 'Mobile Money test',
          type: 'MOBILE_MONEY',
        },
      })
    ).id;
    const wallet = await prisma.wallet.create({
      data: { ownerType: 'BRANCH', branchId: org.branchId, currencyCode: CUR },
    });
    org.walletId = wallet.id;
    const wallet2 = await prisma.wallet.create({
      data: { ownerType: 'BRANCH', branchId: org2.branchId, currencyCode: CUR },
    });
    platformId = (
      await prisma.wallet.create({
        data: { ownerType: 'PLATFORM', currencyCode: CUR },
      })
    ).id;
    payer1 = (
      await prisma.user.create({
        data: {
          phone: `+99${randomUUID().replace(/\D/g, '').padEnd(9, '1').slice(0, 9)}`,
          email: `${tag.toLowerCase()}1@test.eclesify`,
          firstName: 'Awa',
          lastName: `Payeuse${tag}`,
        },
      })
    ).id;
    payer2 = (
      await prisma.user.create({
        data: {
          phone: `+99${randomUUID().replace(/\D/g, '').padEnd(9, '2').slice(0, 9)}`,
          firstName: 'Koffi',
          lastName: `Payeur${tag}`,
        },
      })
    ).id;
    const series = await prisma.series.create({
      data: { branchId: org.branchId, title: `${tag} Série` },
    });
    const media = await prisma.mediaFile.create({
      data: {
        organizationId: org.id,
        kind: 'AUDIO',
        originalPath: `test/${tag}/a.mp3`,
        streamPath: `test/${tag}/a.m4a`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 60,
        status: 'READY',
      },
    });
    teachingId = (
      await prisma.teaching.create({
        data: {
          branchId: org.branchId,
          preacherId: payer1,
          createdById: payer1,
          seriesId: series.id,
          title: `${tag} La foi qui agit`,
          bibleReferences: [],
          mediaId: media.id,
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - 60_000),
        },
      })
    ).id;

    // 1. Semence, le fidèle paie les frais : prix 10 000, FA 500 (5 %), total 10 500, net 10 000
    await pay({
      key: 'seed-payer',
      amount: 10000,
      total: 10500,
      net: 10000,
      fee: 500,
      rate: 5,
      bearer: 'PAYER',
      est: 150,
      payerId: payer1,
      payload: {
        status: 'success',
        amount: 10000,
        fees: 150,
        currency: 'XOF',
        transactionId: `TRX-${tag}-seed-payer`,
        cardNumber: '4111111111111111',
        cvv: '123',
      },
    });
    // 2. Semence, le ministère paie : prix 20 000, FA 1 000, total 20 000, net 19 000
    await pay({
      key: 'seed-org',
      amount: 20000,
      total: 20000,
      net: 19000,
      fee: 1000,
      rate: 5,
      bearer: 'ORGANIZATION',
      est: 300,
      payerId: payer2,
    });
    // 3. Mode « fidèle paie les frais FineoPay » : aucun frais Eclesify
    await pay({
      key: 'seed-nofee',
      amount: 5000,
      fee: 0,
      rate: 0,
      bearer: 'PAYER',
      mode: 'PAYER',
      payerId: payer1,
    });
    // 4. Ancien paiement (commission 5 % = 400, sans frais de service)
    await pay({
      key: 'seed-legacy',
      amount: 8000,
      total: 8000,
      net: 7600,
      fee: null,
      rate: null,
      bearer: null,
      mode: null,
      commission: 400,
      payerId: payer2,
    });
    // 5. Achat boutique : prix 15 000, FA 1 050, total 16 050
    const purchase = await pay({
      key: 'purchase',
      type: 'PURCHASE',
      amount: 15000,
      total: 16050,
      net: 15000,
      fee: 1050,
      rate: 7,
      bearer: 'PAYER',
      est: 400,
      reported: 380,
      payerId: payer1,
    });
    // Tentatives non abouties (hors encaissé) et paiement de l'autre ministère
    await pay({ key: 'seed-failed', status: 'FAILED', amount: 3000 });
    await pay({ key: 'seed-pending', status: 'PENDING', amount: 2000 });
    const product = await prisma.product.create({
      data: { organizationId: org.id, title: `${tag} Bible`, images: [] },
    });
    const variant = await prisma.productVariant.create({
      data: { productId: product.id, name: 'Relié', price: D(7500) },
    });
    orderNumber = `CMD-${tag.slice(-6)}`;
    await prisma.order.create({
      data: {
        number: orderNumber,
        buyerId: payer1,
        organizationId: org.id,
        branchId: org.branchId,
        status: 'PAID',
        subtotal: D(15000),
        serviceFee: D(1050),
        total: D(16050),
        currencyCode: CUR,
        paymentId: purchase.id,
        paidAt: new Date(),
        items: {
          create: [
            {
              variantId: variant.id,
              productId: product.id,
              productTitle: `${tag} Bible`,
              variantName: 'Relié',
              unitPrice: D(7500),
              quantity: 2,
              lineTotal: D(15000),
            },
          ],
        },
      },
    });

    // Retraits : payé (frais 2 %), refusé, en cours
    const wdBase = {
      method: 'MOBILE_MONEY' as const,
      destination: '+2250700000000',
      holderName: 'Titulaire',
      requestedById: payer1,
      walletId: wallet.id,
    };
    const paid = await prisma.withdrawal.create({
      data: {
        ...wdBase,
        amount: D(10000),
        feeRate: D(2),
        feeAmount: D(200),
        netAmount: D(9800),
        status: 'PAID',
        paidAt: new Date(),
      },
    });
    const rejected = await prisma.withdrawal.create({
      data: {
        ...wdBase,
        amount: D(3000),
        feeRate: D(2),
        feeAmount: D(60),
        netAmount: D(2940),
        status: 'REJECTED',
        closedAt: new Date(),
      },
    });
    const pending = await prisma.withdrawal.create({
      data: {
        ...wdBase,
        amount: D(2000),
        feeRate: D(2),
        feeAmount: D(40),
        netAmount: D(1960),
        status: 'REQUESTED',
      },
    });

    const id = ids;
    await prisma.ledgerEntry.createMany({
      data: [
        led(wallet.id, 'PAYMENT_RECEIVED', 10000, {
          paymentId: id['seed-payer'],
        }),
        led(platformId, 'PLATFORM_COMMISSION', 500, {
          paymentId: id['seed-payer'],
        }),
        led(wallet.id, 'PAYMENT_RECEIVED', 20000, {
          paymentId: id['seed-org'],
        }),
        led(wallet.id, 'PLATFORM_COMMISSION', -1000, {
          paymentId: id['seed-org'],
        }),
        led(platformId, 'PLATFORM_COMMISSION', 1000, {
          paymentId: id['seed-org'],
        }),
        led(wallet.id, 'PAYMENT_RECEIVED', 5000, {
          paymentId: id['seed-nofee'],
        }),
        led(wallet.id, 'PAYMENT_RECEIVED', 8000, {
          paymentId: id['seed-legacy'],
        }),
        led(wallet.id, 'PLATFORM_COMMISSION', -400, {
          paymentId: id['seed-legacy'],
        }),
        led(platformId, 'PLATFORM_COMMISSION', 400, {
          paymentId: id['seed-legacy'],
        }),
        led(wallet.id, 'PAYMENT_RECEIVED', 15000, { paymentId: purchase.id }),
        led(platformId, 'PLATFORM_COMMISSION', 1050, {
          paymentId: purchase.id,
        }),
        led(wallet.id, 'WITHDRAWAL', -10000, { withdrawalId: paid.id }),
        led(platformId, 'PLATFORM_COMMISSION', 200, { withdrawalId: paid.id }),
        led(wallet.id, 'WITHDRAWAL', -3000, { withdrawalId: rejected.id }),
        led(wallet.id, 'WITHDRAWAL_REVERSAL', 3000, {
          withdrawalId: rejected.id,
        }),
        led(wallet.id, 'WITHDRAWAL', -2000, { withdrawalId: pending.id }),
      ],
    });

    // Deuxième devise : un encaissement sans écriture au registre (incohérence volontaire)
    await pay({
      key: 'orphan',
      amount: 1000,
      total: 1000,
      net: 1000,
      fee: 0,
      mode: 'PAYER',
      currency: CUR2,
      countryId: c2.id,
      branchId: orgC2.branchId,
    });
    void wallet2;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Garde Super Admin', () => {
    it('refuse les routes à un autre compte (403) et sans connexion (401)', async () => {
      const paths = [
        '/api/v1/admin/finance/report',
        '/api/v1/admin/transactions',
        '/api/v1/admin/transactions/stats',
        `/api/v1/admin/transactions/${ids['seed-payer']}`,
      ];
      for (const path of paths) {
        await api().get(path).set(bearer(other)).expect(403);
        await api().get(path).expect(401);
      }
    });
  });

  describe('Bilan financier', () => {
    const report = async (query: Record<string, string> = {}) => {
      const res = await api()
        .get('/api/v1/admin/finance/report')
        .query({ from: day(-1), to: day(1), currency: CUR, ...query })
        .set(bearer(superAdmin))
        .expect(200);
      return res.body as Record<string, any>;
    };

    it('entrées : encaissé, prix et frais, par type', async () => {
      const r = await report();
      expect(r.currencies).toHaveLength(1);
      const c = r.currencies[0];
      expect(c.currencyCode).toBe(CUR);
      const i = c.current.inflows;
      // semences 10 500 + 20 000 + 5 000 + 8 000, achat 16 050
      expect(i.total).toBe(59550);
      expect(i.price).toBe(58000);
      expect(i.payerFees).toBe(1550);
      expect(i.count).toBe(5);
      expect(i.byType.SEED).toMatchObject({
        count: 4,
        price: 43000,
        total: 43500,
      });
      expect(i.byType.PURCHASE).toMatchObject({
        count: 1,
        price: 15000,
        total: 16050,
      });
      expect(i.byType.TICKET.count).toBe(0);
    });

    it('répartition : ministères, FineoPay, Eclesify, frais de retrait', async () => {
      const s = (await report()).currencies[0].current.split;
      expect(s.ministries).toBe(56600);
      expect(s.serviceFee).toBe(2950);
      expect(s.serviceFeeByPayers).toBe(1550);
      expect(s.serviceFeeByMinistries).toBe(1400);
      expect(s.providerEstimated).toBe(850);
      expect(s.providerReported).toBe(380);
      expect(s.providerReportedCount).toBe(1);
      expect(s.ecclesifyEstimated).toBe(2100);
      expect(s.ecclesifyReported).toBe(2120);
      expect(s.withdrawalFees).toBe(200);
      // ministères + FineoPay + Eclesify refont l'encaissé
      expect(s.ministries + s.providerEstimated + s.ecclesifyEstimated).toBe(
        59550,
      );
    });

    it('sorties : retraits versés (net), en cours (réservés), refusé libéré', async () => {
      const o = (await report()).currencies[0].current.outflows;
      expect(o.withdrawalsPaid).toEqual({
        count: 1,
        gross: 10000,
        fees: 200,
        net: 9800,
      });
      expect(o.withdrawalsPending).toEqual({ count: 1, amount: 2000 });
      expect(o.refunds).toBe(0);
      expect(o.total).toBe(9800);
    });

    it('soldes et écart de contrôle à 0', async () => {
      const c = (await report()).currencies[0];
      expect(c.balances.ministries).toEqual({
        total: 46600,
        available: 44600,
        reserved: 2000,
      });
      expect(c.balances.platform.balance).toBe(3150);
      expect(c.balances.platform.providerShareEstimated).toBe(850);
      expect(c.balances.platform.ecclesifyEstimated).toBe(2300);
      expect(c.control).toEqual({
        inflows: 59550,
        outflows: 9800,
        balances: 49750,
        gap: 0,
        ok: true,
      });
    });

    it('signale un écart quand un encaissement n’a pas d’écriture au registre', async () => {
      const c = (await report({ currency: CUR2 })).currencies[0];
      expect(c.control.gap).toBe(1000);
      expect(c.control.ok).toBe(false);
    });

    it('table mensuelle sur 12 mois et comparaison avec la période précédente', async () => {
      const r = await report({ compare: 'true' });
      const c = r.currencies[0];
      expect(r.months).toHaveLength(12);
      expect(c.monthly).toHaveLength(12);
      const last = c.monthly[11];
      expect(last.inflows).toBe(59550);
      expect(last.ministries).toBe(56600);
      expect(last.withdrawalFees).toBe(200);
      expect(last.withdrawalsPaid).toBe(9800);
      expect(last.ministriesBalance).toBe(46600);
      expect(last.platformBalance).toBe(3150);
      expect(last.gap).toBe(0);
      expect(r.previousPeriod).not.toBeNull();
      expect(c.previous.inflows.total).toBe(0);
      expect(c.previousBalances.ministries.total).toBe(0);
    });

    it('sans devise demandée, regroupe par devise sans les additionner', async () => {
      const res = await api()
        .get('/api/v1/admin/finance/report')
        .query({ from: day(-1), to: day(1) })
        .set(bearer(superAdmin))
        .expect(200);
      const r = res.body as Record<string, any>;
      const codes = r.currencies.map(
        (c: { currencyCode: string }) => c.currencyCode,
      );
      expect(codes).toEqual(expect.arrayContaining([CUR, CUR2]));
      const c2 = r.currencies.find(
        (c: { currencyCode: string }) => c.currencyCode === CUR2,
      );
      expect(c2.current.inflows.total).toBe(1000);
    });

    it('refuse une période inversée (400)', async () => {
      await api()
        .get('/api/v1/admin/finance/report')
        .query({ from: day(2), to: day(-2) })
        .set(bearer(superAdmin))
        .expect(400);
    });
  });

  describe('Transactions', () => {
    const list = async (query: Record<string, string | number> = {}) =>
      (
        await api()
          .get('/api/v1/admin/transactions')
          .query({ country: ISO2, ...query })
          .set(bearer(superAdmin))
          .expect(200)
      ).body as { items: Record<string, any>[]; total: number };

    it('liste paginée, filtres et tri', async () => {
      expect((await list()).total).toBe(7);
      const page = await list({
        limit: 3,
        page: 2,
        sort: 'amount',
        order: 'desc',
      });
      expect(page.items).toHaveLength(3);
      expect(page.total).toBe(7);
      expect((await list({ type: 'PURCHASE' })).total).toBe(1);
      expect((await list({ status: 'FAILED' })).total).toBe(1);
      expect((await list({ organizationId: org2.id })).total).toBe(0);
      expect((await list({ organizationId: org.id })).total).toBe(7);
      expect((await list({ method: `MM${tag}` })).total).toBe(7);
      expect((await list({ method: 'AUTRE' })).total).toBe(0);
      expect((await list({ from: day(-3), to: day(-2) })).total).toBe(0);
      expect((await list({ from: day(-1), to: day(1) })).total).toBe(7);
      const sorted = await list({ sort: 'total', order: 'asc', limit: 100 });
      const totals = sorted.items.map((i) => i.total as number);
      expect(totals).toEqual([...totals].sort((a, b) => a - b));
    });

    it('recherche : référence, reçu, n° de commande, payeur, téléphone', async () => {
      expect((await list({ q: `${tag}-seed-org` })).total).toBe(1);
      expect((await list({ q: `RC-${tag}-purchase` })).total).toBe(1);
      expect((await list({ q: orderNumber })).items[0]?.type).toBe('PURCHASE');
      expect((await list({ q: `Payeuse${tag}` })).total).toBe(3);
      expect((await list({ q: 'Awa Payeuse' })).total).toBe(3);
      expect((await list({ q: '+2250700000000' })).total).toBe(7);
      expect((await list({ q: `${tag.toLowerCase()}1@test` })).total).toBe(3);
      expect((await list({ q: 'introuvable-xyz' })).total).toBe(0);
    });

    it('lignes : cible, frais, total, net', async () => {
      const buy = (await list({ type: 'PURCHASE' })).items[0];
      expect(buy).toMatchObject({
        amount: 15000,
        serviceFee: 1050,
        total: 16050,
        net: 15000,
        orderNumber,
        target: { kind: 'PRODUCTS', quantity: 2 },
        organization: { id: org.id },
        payer: { name: `Awa Payeuse${tag}` },
      });
      const noFee = (await list({ q: `${tag}-seed-nofee` })).items[0];
      expect(noFee.serviceFee).toBe(0);
      expect(noFee.target.kind).toBe('TEACHING');
      const legacy = (await list({ q: `${tag}-seed-legacy` })).items[0];
      expect(legacy).toMatchObject({ serviceFee: 400, net: 7600, total: 8000 });
    });

    it('statistiques par type, statut et tops', async () => {
      const res = await api()
        .get('/api/v1/admin/transactions/stats')
        .query({ country: ISO2, from: day(-1), to: day(1) })
        .set(bearer(superAdmin))
        .expect(200);
      const b = res.body as Record<string, any>;
      const seed = b.byType.find((t: { type: string }) => t.type === 'SEED');
      // 4 réussies + 1 échouée ; la tentative en attente n'est pas comptée
      expect(seed).toMatchObject({
        currency: CUR,
        attempted: 5,
        succeeded: 4,
        failed: 1,
        price: 43000,
        fee: 1900,
        total: 43500,
        net: 41600,
        payers: 2,
        averageBasket: 10875,
      });
      expect(seed.successRate).toBeCloseTo(0.8);
      const purchase = b.byType.find(
        (t: { type: string }) => t.type === 'PURCHASE',
      );
      expect(purchase).toMatchObject({
        succeeded: 1,
        total: 16050,
        payers: 1,
        successRate: 1,
      });
      const status = Object.fromEntries(
        b.byStatus.map((s: { status: string; count: number }) => [
          s.status,
          s.count,
        ]),
      );
      expect(status).toMatchObject({ SUCCEEDED: 5, FAILED: 1, PENDING: 1 });
      expect(b.bucket).toBe('day');
      expect(
        b.series.reduce((n: number, s: { total: number }) => n + s.total, 0),
      ).toBe(59550);
      expect(b.topMinistries[0]).toMatchObject({
        id: org.id,
        count: 5,
        total: 59550,
      });
      expect(b.topTeachings[0]).toMatchObject({ count: 4, total: 43500 });
      expect(b.topProducts[0]).toMatchObject({
        quantity: 2,
        amount: 15000,
        orders: 1,
      });
      // le total des filtres de la liste et des statistiques concordent
      const filtered = await api()
        .get('/api/v1/admin/transactions/stats')
        .query({ country: ISO2, type: 'PURCHASE' })
        .set(bearer(superAdmin))
        .expect(200);
      expect(filtered.body.byType).toHaveLength(1);
    });

    it('détail d’un paiement : montants, registre, notification sans donnée de carte', async () => {
      const res = await api()
        .get(`/api/v1/admin/transactions/${ids['seed-payer']}`)
        .set(bearer(superAdmin))
        .expect(200);
      const d = res.body as Record<string, any>;
      expect(d).toMatchObject({
        reference: `${tag}-seed-payer`,
        receiptNumber: `RC-${tag}-seed-payer`,
        providerReference: `TRX-${tag}-seed-payer`,
        status: 'SUCCEEDED',
        payer: {
          name: `Awa Payeuse${tag}`,
          email: `${tag.toLowerCase()}1@test.eclesify`,
        },
        target: { kind: 'TEACHING' },
      });
      expect(d.amounts).toMatchObject({
        price: 10000,
        serviceFee: 500,
        serviceFeeRate: 5,
        feeBearer: 'PAYER',
        total: 10500,
        providerFeesPaidBy: 'PLATFORM',
        providerFeeEstimate: 150,
        ecclesifyEstimate: 350,
        net: 10000,
        legacyCommission: null,
      });
      expect(d.timeline.map((t: { step: string }) => t.step)).toEqual([
        'CREATED',
        'PENDING',
        'SUCCEEDED',
      ]);
      expect(d.ledgerEntries).toHaveLength(2);
      expect(
        d.ledgerEntries.map((e: { amount: number }) => e.amount).sort(),
      ).toEqual([500, 10000].sort());
      expect(d.providerPayload).toEqual({
        status: 'success',
        amount: 10000,
        fees: 150,
        currency: 'XOF',
        transactionId: `TRX-${tag}-seed-payer`,
      });
      const text = JSON.stringify(d);
      expect(text).not.toContain('4111111111111111');
      expect(text).not.toContain('cvv');
      expect(text).not.toContain('cardNumber');
    });

    it('détail : ancien paiement, échec, achat avec commande ; 404 si inconnu', async () => {
      const get = async (key: string) =>
        (
          await api()
            .get(`/api/v1/admin/transactions/${ids[key]}`)
            .set(bearer(superAdmin))
            .expect(200)
        ).body as Record<string, any>;
      const legacy = await get('seed-legacy');
      expect(legacy.amounts.legacyCommission).toEqual({ rate: 5, amount: 400 });
      expect(legacy.amounts.ecclesifyEstimate).toBeNull();
      const failed = await get('seed-failed');
      expect(failed.failureReason).toBe('Solde insuffisant');
      expect(failed.timeline.at(-1).step).toBe('FAILED');
      const buy = await get('purchase');
      expect(buy.order).toMatchObject({
        number: orderNumber,
        items: [{ quantity: 2 }],
      });
      expect(buy.amounts.providerFeeReported).toBe(380);
      const nofee = await get('seed-nofee');
      expect(nofee.amounts).toMatchObject({
        serviceFee: 0,
        providerFeesPaidBy: 'PAYER',
        ecclesifyEstimate: null,
      });
      await api()
        .get(`/api/v1/admin/transactions/${randomUUID()}`)
        .set(bearer(superAdmin))
        .expect(404);
    });
  });

  describe('Fiche d’un ministère : finances', () => {
    it('cartes, portefeuilles, retraits et série mensuelle', async () => {
      const res = await api()
        .get(`/api/v1/admin/organizations/${org.id}/finances`)
        .set(bearer(superAdmin))
        .expect(200);
      const s = res.body.summary as Record<string, any>;
      expect(s.seeds).toMatchObject({ count: 4, price: 43000, total: 43500 });
      expect(s.shop).toMatchObject({ count: 1, price: 15000, total: 16050 });
      expect(s.serviceFeesSplit).toEqual({ payers: 1550, ministry: 1400 });
      expect(s.walletTotals).toEqual({
        total: 46600,
        available: 44600,
        reserved: 2000,
      });
      expect(s.withdrawals).toMatchObject({
        pendingCount: 1,
        pendingAmount: 2000,
        paidAmount: 10000,
        paidNet: 9800,
        feesPaid: 200,
      });
      expect(s.monthly.length).toBeGreaterThan(0);
      expect(res.body.total).toBe(7);
      expect(res.body.items[0].reference).toContain(tag);
    });
  });
});

import { API_KEY, CALLBACK_TOKEN, FAKE_PORT } from './fineopay-env';
import { INestApplication } from '@nestjs/common';
import * as http from 'node:http';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PaymentExpiryService } from '../src/payments/payment-expiry.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, loginSuperAdmin, randomCiPhone } from './helpers';

void API_KEY;

/** Faux serveur FineoPay : aucun appel réel. */
function startFakeFineoPay() {
  const links = new Map<string, { amount: number; redirectUrl: string }>();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && req.url?.endsWith('/checkout-link')) {
        const body = JSON.parse(raw) as Record<string, unknown>;
        links.set(String(body.syncRef), {
          amount: Number(body.amount),
          redirectUrl: String(body.redirectUrl),
        });
        return send(200, {
          data: {
            checkoutLink: `https://pay.fake.test/c/${String(body.syncRef)}`,
            linkCode: `LINK-${String(body.syncRef)}`,
          },
        });
      }
      const m = /\/transactions\/([^/?]+)/.exec(req.url ?? '');
      if (req.method === 'GET' && m) {
        const ref = decodeURIComponent(m[1]);
        const link = links.get(ref.replace(/^TRX-/, ''));
        if (!link) return send(500, { message: 'inconnu' });
        return send(200, {
          data: {
            transaction: {
              reference: ref,
              amount: link.amount,
              fees: 30,
              direction: 'cashin',
              status: 'success',
              payLink: { redirectUrl: link.redirectUrl },
            },
          },
        });
      }
      send(404, {});
    });
  });
  return { server };
}

// PNG 1×1 valide (signature binaire vérifiée par l'envoi)
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Boutique (e2e, faux serveur FineoPay)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const fake = startFakeFineoPay();
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const tag = `Sh${Date.now().toString(36)}`;
  const CB = '/api/v1/payments/fineopay/callback';

  let countryId: string;
  let orgId: string;
  let mainId: string;
  let secondId: string;
  let variantId: string;
  let productId: string;
  let imageKey: string;
  let orgAdmin: { id: string; token: string };
  let branchAdmin: { id: string; token: string };
  let buyer: { id: string; token: string };
  let stranger: { id: string; token: string };
  let sa: string;
  const userIds: string[] = [];
  const base = () => `/api/v1/organizations/${orgId}/shop`;

  const makeUser = async (data: Record<string, string | null> = {}) => {
    const u = await prisma.user.create({
      data: { phone: `+225${randomCiPhone()}`, ...data },
    });
    userIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    return { id: u.id, token: accessToken };
  };
  const stock = (branchId: string) =>
    prisma.productStock.findUniqueOrThrow({
      where: { variantId_branchId: { variantId, branchId } },
    });
  const order = (quantity: number, branchId = mainId) =>
    api()
      .post('/api/v1/shop/orders')
      .set(bearer(buyer.token))
      .send({ variantId, branchId, quantity, client: 'app' });
  const pay = (reference: string) =>
    api()
      .post(CB)
      .set('X-Callback-Token', CALLBACK_TOKEN)
      .send({
        syncRef: reference,
        reference: `TRX-${reference}`,
        status: 'success',
        amount: undefined,
      });

  beforeAll(async () => {
    await new Promise<void>((r) =>
      fake.server.listen(FAKE_PORT, '127.0.0.1', r),
    );
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const z = tag
      .slice(-2)
      .toUpperCase()
      .replace(/[^A-Z]/g, 'Q');
    const country = await prisma.country.create({
      data: {
        iso2: `Y${z[0]}`,
        iso3: `Y${z}X`.slice(0, 3),
        name: `Pays ${tag}`,
        phoneCode: '+998',
        phoneLength: 10,
        currencyCode: 'XOF',
        currencySymbol: 'FCFA',
        timezone: 'UTC',
        suggestedAmounts: [500],
        minAmount: 100,
        maxAmount: 1_000_000,
        shopServiceFeeRate: 7,
        providerFeesPaidBy: 'PLATFORM', // frais de service actifs
        isActive: true,
      },
    });
    countryId = country.id;
    orgAdmin = await makeUser({ firstName: 'Admin' });
    branchAdmin = await makeUser({ firstName: 'Second' });
    buyer = await makeUser({ firstName: 'Awa', lastName: 'Kone' });
    stranger = await makeUser();
    const org = await prisma.organization.create({
      data: {
        countryId,
        name: `Eglise ${tag}`,
        slug: `eglise-${tag}`,
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date(),
      },
    });
    orgId = org.id;
    mainId = (
      await prisma.branch.create({
        data: { organizationId: orgId, name: `Principale ${tag}` },
      })
    ).id;
    secondId = (
      await prisma.branch.create({
        data: {
          organizationId: orgId,
          name: `Seconde ${tag}`,
          parentId: mainId,
        },
      })
    ).id;
    await prisma.branchRole.createMany({
      data: [
        { userId: orgAdmin.id, branchId: mainId, role: 'ORG_ADMIN' },
        { userId: branchAdmin.id, branchId: secondId, role: 'BRANCH_ADMIN' },
      ],
    });
    sa = await loginSuperAdmin(app);
  });

  afterAll(async () => {
    const orders = await prisma.order.findMany({
      where: { organizationId: orgId },
      select: { id: true, paymentId: true },
    });
    const paymentIds = orders.map((o) => o.paymentId);
    await prisma.order.deleteMany({ where: { organizationId: orgId } });
    await prisma.ledgerEntry.deleteMany({
      where: { paymentId: { in: paymentIds } },
    });
    await prisma.wallet.deleteMany({
      where: { branchId: { in: [mainId, secondId] } },
    });
    await prisma.paymentWebhookEvent.deleteMany({
      where: { createdAt: { gt: new Date(Date.now() - 3_600_000) } },
    });
    await prisma.wallet.deleteMany({
      where: { ownerType: 'PLATFORM', ledgerEntries: { none: {} } },
    });
    await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
    await prisma.product.deleteMany({ where: { organizationId: orgId } });
    await prisma.productStock.deleteMany({
      where: { branchId: { in: [mainId, secondId] } },
    });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { actorId: { in: userIds } },
          { entityType: 'Order', entityId: { in: orders.map((o) => o.id) } },
        ],
      },
    });
    await prisma.branchRole.deleteMany({
      where: { branchId: { in: [mainId, secondId] } },
    });
    await prisma.branch.deleteMany({ where: { id: secondId } });
    await prisma.branch.deleteMany({ where: { id: mainId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.country.deleteMany({ where: { id: countryId } });
    await prisma.refreshToken.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
    await new Promise((r) => fake.server.close(r));
  });

  it('catalogue : seul l’administrateur du ministère crée un produit', async () => {
    const up = await api()
      .post(`${base()}/images`)
      .set(bearer(orgAdmin.token))
      .attach('file', PNG, 'livre.png')
      .expect(201);
    imageKey = up.body.key;
    expect(imageKey).toContain(`organizations/${orgId}/shop/`);
    await api()
      .post(`${base()}/images`)
      .set(bearer(buyer.token))
      .attach('file', PNG, 'x.png')
      .expect(403);

    const body = {
      title: `Mon livre ${tag}`,
      description: 'Un livre',
      category: 'BOOK',
      images: [imageKey],
      maxPerOrder: 3,
      variants: [{ name: 'Relié', price: 5000 }],
    };
    await api()
      .post(`${base()}/products`)
      .set(bearer(branchAdmin.token))
      .send(body)
      .expect(403);
    await api()
      .post(`${base()}/products`)
      .set(bearer(orgAdmin.token))
      .send({ ...body, images: ['organizations/autre/shop/x.png'] })
      .expect(400);
    const res = await api()
      .post(`${base()}/products`)
      .set(bearer(orgAdmin.token))
      .send(body)
      .expect(201);
    productId = res.body.id;
    variantId = res.body.variants[0].id;
    expect(res.body).toMatchObject({ status: 'DRAFT', currencyCode: 'XOF' });
    // brouillon : invisible et non commandable
    await api().get(`/api/v1/shop/products/${productId}`).expect(404);
    await api()
      .post(`${base()}/products/${productId}/publish`)
      .set(bearer(orgAdmin.token))
      .expect(200);
  });

  it('stock par branche : BRANCH_ADMIN seulement sur ses branches', async () => {
    const put = (token: string, branchId: string, quantity: number) =>
      api()
        .put(`${base()}/products/${productId}/stock`)
        .set(bearer(token))
        .send({ variantId, branchId, quantity });
    await put(orgAdmin.token, mainId, 4).expect(200);
    await put(branchAdmin.token, secondId, 2).expect(200);
    await put(branchAdmin.token, mainId, 99).expect(403);
    const adj = await api()
      .post(`${base()}/products/${productId}/stock/adjust`)
      .set(bearer(orgAdmin.token))
      .send({ variantId, branchId: mainId, delta: -10 })
      .expect(409);
    expect(JSON.stringify(adj.body)).toContain('insuffisant');
    expect((await stock(mainId)).quantity).toBe(4);
  });

  it('public : liste, détail (branches avec stock) et devis avec frais de service', async () => {
    const list = await api()
      .get(`/api/v1/shop/organizations/eglise-${tag}/products`)
      .expect(200);
    expect(list.body).toMatchObject({
      total: 1,
      items: [{ id: productId, priceMin: 5000, available: true }],
    });
    const detail = await api()
      .get(`/api/v1/shop/products/${productId}`)
      .expect(200);
    expect(detail.body.branches).toHaveLength(2);
    expect(detail.body.branches[0].stock[0]).toHaveProperty('available');
    const q = await api()
      .get('/api/v1/shop/quote')
      .query({ variantId, branchId: mainId, quantity: 2 })
      .expect(200);
    expect(q.body).toMatchObject({
      subtotal: 10000,
      serviceFee: 700,
      total: 10700,
    });
  });

  let first: { id: string; paymentId: string; reference: string };

  it('commande : réserve le stock, paiement PURCHASE figé, retour boutique', async () => {
    await api()
      .post('/api/v1/shop/orders')
      .send({ variantId, branchId: mainId, quantity: 1 })
      .expect(401);
    await order(4).expect(400); // maxPerOrder = 3
    await order(6).expect(400);
    const res = await order(2).expect(201);
    expect(res.body).toMatchObject({
      status: 'PENDING_PAYMENT',
      subtotal: 10000,
      serviceFee: 700,
      total: 10700,
      pickupCode: null,
      pickupToken: null,
    });
    expect(res.body.number).toMatch(/^CMD-[A-Z0-9]{6}$/);
    expect(res.body.checkoutUrl).toMatch(/^https:\/\/pay\.fake\.test\/c\/ECL-/);
    const s = await stock(mainId);
    expect([s.quantity, s.reserved]).toEqual([2, 2]);
    const o = await prisma.order.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { payment: true },
    });
    expect(o.payment).toMatchObject({ type: 'PURCHASE', branchId: mainId });
    first = {
      id: o.id,
      paymentId: o.paymentId,
      reference: o.payment.reference,
    };
    // stock insuffisant pendant la réservation
    await order(3).expect(409);
    // une autre personne ne voit pas la commande
    await api()
      .get(`/api/v1/shop/orders/${first.id}`)
      .set(bearer(stranger.token))
      .expect(404);
  });

  it('paiement réussi : PAID, réservé libéré, code de retrait, registre de la branche', async () => {
    await pay(first.reference).expect(200);
    const s = await stock(mainId);
    expect([s.quantity, s.reserved]).toEqual([2, 0]);
    const o = await api()
      .get(`/api/v1/shop/orders/${first.id}`)
      .set(bearer(buyer.token))
      .expect(200);
    expect(o.body.status).toBe('PAID');
    expect(o.body.pickupCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(o.body.pickupToken).toContain(first.id);
    expect(o.body.checkoutUrl).toBeNull();
    const entries = await prisma.ledgerEntry.findMany({
      where: { paymentId: first.paymentId },
    });
    expect(entries.map((e) => [e.type, Number(e.amount)]).sort()).toEqual(
      [
        ['PAYMENT_RECEIVED', 10000],
        ['PLATFORM_COMMISSION', 700],
      ].sort(),
    );
    // notification rejouée : sans effet
    await pay(first.reference).expect(200);
    expect((await stock(mainId)).reserved).toBe(0);
    const mine = await api()
      .get('/api/v1/me/shop/orders')
      .set(bearer(buyer.token))
      .expect(200);
    expect(mine.body.items[0].id).toBe(first.id);
  });

  it('ministère : liste, prête, retrait par code (une seule fois, droits par branche)', async () => {
    const list = await api()
      .get(`${base()}/orders`)
      .set(bearer(orgAdmin.token))
      .query({ status: 'PAID', q: 'Kone' })
      .expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].pickupCode).toBeNull();
    // le BRANCH_ADMIN de la seconde branche ne voit pas la commande de la branche principale
    const other = await api()
      .get(`${base()}/orders`)
      .set(bearer(branchAdmin.token))
      .expect(200);
    expect(other.body.total).toBe(0);
    await api()
      .get(`${base()}/orders/${first.id}`)
      .set(bearer(branchAdmin.token))
      .expect(404);
    await api().get(`${base()}/orders`).set(bearer(buyer.token)).expect(403);

    await api()
      .post(`${base()}/orders/${first.id}/ready`)
      .set(bearer(orgAdmin.token))
      .expect(200);
    await api()
      .post(`${base()}/orders/${first.id}/ready`)
      .set(bearer(orgAdmin.token))
      .expect(409);

    const code = (
      await prisma.order.findUniqueOrThrow({ where: { id: first.id } })
    ).pickupCode!;
    await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(orgAdmin.token))
      .send({ code: 'ZZZZZZ' })
      .expect(404);
    await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(branchAdmin.token))
      .send({ code })
      .expect(403); // autre branche
    const ok = await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(orgAdmin.token))
      .send({ code: code.toLowerCase() })
      .expect(200);
    expect(ok.body.order.status).toBe('PICKED_UP');
    expect(ok.body.buyer).toMatchObject({ firstName: 'Awa' });
    await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(orgAdmin.token))
      .send({ code })
      .expect(409);

    const stats = await api()
      .get(`${base()}/stats`)
      .set(bearer(orgAdmin.token))
      .expect(200);
    expect(stats.body).toMatchObject({
      toPrepare: 0,
      monthOrders: 1,
      monthRevenue: 10000,
    });
  });

  it('retrait par jeton signé (QR)', async () => {
    const res = await order(1, secondId).expect(201);
    const ref = (
      await prisma.order.findUniqueOrThrow({
        where: { id: res.body.id },
        include: { payment: true },
      })
    ).payment.reference;
    await pay(ref).expect(200);
    const detail = await api()
      .get(`/api/v1/shop/orders/${res.body.id}`)
      .set(bearer(buyer.token))
      .expect(200);
    await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(branchAdmin.token))
      .send({ token: `${detail.body.pickupToken}x` })
      .expect(404);
    await api()
      .post(`${base()}/orders/pickup`)
      .set(bearer(branchAdmin.token))
      .send({ token: detail.body.pickupToken })
      .expect(200);
  });

  it('expiration : stock rendu une seule fois', async () => {
    const before = await stock(mainId);
    const res = await order(2).expect(201);
    expect((await stock(mainId)).quantity).toBe(before.quantity - 2);
    await prisma.order.update({
      where: { id: res.body.id },
      data: { reservedUntil: new Date(Date.now() - 60_000) },
    });
    const expiry = app.get(PaymentExpiryService);
    await expiry.expireStale();
    await expiry.expireStale();
    const after = await stock(mainId);
    expect([after.quantity, after.reserved]).toEqual([before.quantity, 0]);
    const o = await prisma.order.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { payment: true },
    });
    expect(o.status).toBe('EXPIRED');
    expect(o.payment.status).toBe('EXPIRED');
  });

  it('Super Admin : masquer / ré-afficher un produit avec motif', async () => {
    await api()
      .post(`/api/v1/admin/shop/products/${productId}/hide`)
      .set(bearer(orgAdmin.token))
      .send({ reason: 'Hors charte' })
      .expect(403);
    await api()
      .post(`/api/v1/admin/shop/products/${productId}/hide`)
      .set(bearer(sa))
      .send({})
      .expect(400);
    await api()
      .post(`/api/v1/admin/shop/products/${productId}/hide`)
      .set(bearer(sa))
      .send({ reason: 'Hors charte' })
      .expect(200);
    await api().get(`/api/v1/shop/products/${productId}`).expect(404);
    await order(1).expect(404);
    const list = await api()
      .get('/api/v1/admin/shop/products')
      .set(bearer(sa))
      .query({ hidden: 'true', q: tag })
      .expect(200);
    expect(list.body.items[0]).toMatchObject({
      id: productId,
      isHidden: true,
      hiddenReason: 'Hors charte',
    });
    const orders = await api()
      .get('/api/v1/admin/shop/orders')
      .set(bearer(sa))
      .query({ organizationId: orgId })
      .expect(200);
    expect(orders.body.total).toBe(2);
    await api()
      .post(`/api/v1/admin/shop/products/${productId}/show`)
      .set(bearer(sa))
      .expect(200);
    await api().get(`/api/v1/shop/products/${productId}`).expect(200);
  });
});

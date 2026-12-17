import { API_KEY, CALLBACK_TOKEN, FAKE_PORT } from './fineopay-env';
import { INestApplication } from '@nestjs/common';
import * as http from 'node:http';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PaymentExpiryService } from '../src/payments/payment-expiry.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { MailMessage } from '../src/mail/mail.service';
import { createTestAppWithMail, randomCiPhone } from './helpers';

interface FakeCheckout {
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

/** Faux serveur FineoPay : aucun appel réel n'est jamais émis. */
function startFakeFineoPay() {
  const checkouts: FakeCheckout[] = [];
  const state = {
    mode: 'ok' as 'ok' | 'error' | 'slow',
    /** Statut renvoyé par FineoPay pour la transaction d'un syncRef */
    statusOverride: new Map<string, string>(),
    /** Adresse de retour renvoyée pour un syncRef (transaction payée sur un autre lien) */
    redirectOverride: new Map<string, string>(),
  };
  const links = new Map<string, { amount: number; redirectUrl: string }>();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (
        req.method === 'POST' &&
        req.url === '/api/v1/business/dev/checkout-link'
      ) {
        const body = JSON.parse(raw) as Record<string, unknown>;
        checkouts.push({ headers: req.headers, body });
        if (state.mode === 'error') return send(500, { message: 'boom' });
        const reply = () => {
          // Format réel de FineoPay : { data: { checkoutLink, linkCode } }, notre référence en syncRef
          links.set(String(body.syncRef), {
            amount: Number(body.amount),
            redirectUrl: String(body.redirectUrl),
          });
          send(200, {
            success: true,
            message: 'Lien de paiement généré avec succès',
            data: {
              checkoutLink: `https://pay.fake.test/c/${String(body.syncRef)}`,
              linkCode: `LINK-${String(body.syncRef)}`,
            },
          });
        };
        if (state.mode === 'slow') return void setTimeout(reply, 2500);
        return reply();
      }
      const m = /\/api\/v1\/business\/dev\/transactions\/([^/?]+)/.exec(
        req.url ?? '',
      );
      if (req.method === 'GET' && m) {
        // Transaction « TRX-<syncRef> » (suffixe « -2 » : seconde transaction du même lien)
        const ref = decodeURIComponent(m[1]);
        const syncRef = ref.replace(/^TRX-/, '').replace(/-2$/, '');
        const link = links.get(syncRef);
        if (!link) return send(500, { message: 'Erreur interne du serveur.' });
        return send(200, {
          success: true,
          message: 'Transaction récupérée avec succès',
          data: {
            transaction: {
              reference: ref,
              amount: link.amount,
              fees: 30,
              direction: 'cashin',
              status: state.statusOverride.get(syncRef) ?? 'success',
              payLink: {
                title: 'Semence',
                inputs: [],
                redirectUrl:
                  state.redirectOverride.get(syncRef) ?? link.redirectUrl,
              },
            },
          },
        });
      }
      send(404, { message: 'not found' });
    });
  });
  return { server, checkouts, state };
}

describe('Semences et FineoPay (e2e, faux serveur)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sent: MailMessage[];
  const fake = startFakeFineoPay();
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const tag = `Fp${Date.now().toString(36)}`;
  const CB = '/api/v1/payments/fineopay/callback';

  let countryId: string;
  let orgId: string;
  let branchId: string;
  let teachingId: string;
  let liveId: string;
  let payer: { id: string; token: string };
  let stranger: { id: string; token: string };
  let treasurer: { id: string; token: string };
  const userIds: string[] = [];
  const startedAt = new Date();

  const makeUser = async (data: Record<string, string | null> = {}) => {
    const u = await prisma.user.create({
      data: { phone: `+225${randomCiPhone()}`, ...data },
    });
    userIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    return { id: u.id, token: accessToken };
  };

  const seed = (amount: number, extra: Record<string, unknown> = {}) =>
    api()
      .post('/api/v1/seeds')
      .set(bearer(payer.token))
      .send({ teachingId, amount, ...extra });

  const callback = (
    body: Record<string, unknown>,
    token: string | null = CALLBACK_TOKEN,
  ) => {
    const r = api().post(CB);
    return (token ? r.set('X-Callback-Token', token) : r).send(body);
  };

  const row = (id: string) =>
    prisma.payment.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    await new Promise<void>((r) =>
      fake.server.listen(FAKE_PORT, '127.0.0.1', r),
    );
    const t = await createTestAppWithMail();
    app = t.app;
    sent = t.sent;
    prisma = app.get(PrismaService);

    const iso2 = tag
      .slice(-2)
      .toUpperCase()
      .replace(/[^A-Z]/g, 'Q');
    const country = await prisma.country.create({
      data: {
        iso2: `Z${iso2[0]}`,
        iso3: `Z${tag
          .slice(-2)
          .toUpperCase()
          .replace(/[^A-Z]/g, 'Q')}X`.slice(0, 3),
        name: `Pays ${tag}`,
        phoneCode: '+999',
        phoneLength: 10,
        currencyCode: 'XOF',
        currencySymbol: 'FCFA',
        timezone: 'UTC',
        suggestedAmounts: [500, 1000],
        minAmount: 200,
        maxAmount: 100000,
        seedServiceFeeRate: 5, // le fidèle paie 5 % en plus du prix (par défaut)
        providerFeesPaidBy: 'PLATFORM', // frais de service Eclesify actifs (futur compte FineoPay)
        isActive: true,
      },
    });
    countryId = country.id;
    payer = await makeUser({
      firstName: 'Awa',
      lastName: 'Kone',
      email: `${tag}@example.test`,
      locale: 'fr',
    });
    stranger = await makeUser();
    treasurer = await makeUser();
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
    const branch = await prisma.branch.create({
      data: { organizationId: orgId, name: `Principale ${tag}` },
    });
    branchId = branch.id;
    await prisma.branchRole.create({
      data: { userId: treasurer.id, branchId, role: 'TREASURER' },
    });
    const teaching = await prisma.teaching.create({
      data: {
        branchId,
        preacherId: treasurer.id,
        createdById: treasurer.id,
        title: `Message ${tag}`,
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
    teachingId = teaching.id;
    const live = await prisma.liveStream.create({
      data: {
        organizationId: orgId,
        platform: 'YOUTUBE',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: `Live ${tag}`,
        status: 'LIVE',
      },
    });
    liveId = live.id;
  });

  afterAll(async () => {
    const payments = await prisma.payment.findMany({
      where: { branchId },
      select: { id: true },
    });
    const ids = payments.map((p) => p.id);
    await prisma.ledgerEntry.deleteMany({ where: { paymentId: { in: ids } } });
    await prisma.wallet.deleteMany({ where: { OR: [{ branchId }] } });
    await prisma.paymentWebhookEvent.deleteMany({
      where: { provider: 'FINEOPAY', createdAt: { gte: startedAt } },
    });
    // Portefeuille plateforme créé par la commission, resté sans écriture
    await prisma.wallet.deleteMany({
      where: { ownerType: 'PLATFORM', ledgerEntries: { none: {} } },
    });
    await prisma.auditLog.deleteMany({
      where: { entityType: 'Payment', entityId: { in: ids } },
    });
    await prisma.auditLog.deleteMany({
      where: {
        action: 'payment.expired',
        createdAt: { gt: new Date(Date.now() - 3_600_000) },
      },
    });
    await prisma.payment.deleteMany({ where: { id: { in: ids } } });
    await prisma.liveStream.deleteMany({ where: { id: liveId } });
    await prisma.teaching.deleteMany({ where: { id: teachingId } });
    await prisma.branchRole.deleteMany({ where: { branchId } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.country.deleteMany({ where: { id: countryId } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.refreshToken.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
    await new Promise((r) => fake.server.close(r));
  });

  it('refuse sans connexion', async () => {
    await api()
      .post('/api/v1/seeds')
      .send({ teachingId, amount: 1000 })
      .expect(401);
  });

  it('applique les limites du pays et exige une seule cible', async () => {
    const low = await seed(100).expect(400);
    expect(JSON.stringify(low.body)).toContain('minimal');
    await seed(200000).expect(400);
    await seed(1000.5).expect(400);
    await api()
      .post('/api/v1/seeds')
      .set(bearer(payer.token))
      .send({ amount: 1000 })
      .expect(400);
    await api()
      .post('/api/v1/seeds')
      .set(bearer(payer.token))
      .send({ teachingId, liveId, amount: 1000 })
      .expect(400);
    expect(fake.checkouts).toHaveLength(0);
  });

  let first: { id: string; reference: string };

  it('crée un paiement PENDING, appelle FineoPay et renvoie l’URL de paiement', async () => {
    const res = await seed(1000, {
      message: 'Que Dieu vous benisse',
      client: 'app',
    }).expect(201);
    expect(res.body).toMatchObject({
      status: 'PENDING',
      amount: 1000,
      price: 1000,
      serviceFee: 50,
      total: 1050,
      netAmount: 1000,
      feeBearer: 'PAYER',
      currencyCode: 'XOF',
      receipt: null,
      target: { type: 'TEACHING', title: `Message ${tag}` },
    });
    expect(res.body.paymentUrl).toMatch(/^https:\/\/pay\.fake\.test\/c\/ECL-/);
    first = { id: res.body.id, reference: res.body.reference };
    const sentToFake = fake.checkouts[0];
    expect(sentToFake.body).toMatchObject({
      title: `Semence - Message ${tag}`,
      amount: 1050, // prix 1000 + frais de service 5 % (50)
      syncRef: first.reference,
      autoRedirect: true,
    });
    expect(String(sentToFake.body.callbackUrl)).toMatch(
      /\/api\/v1\/payments\/fineopay\/callback$/,
    );
    expect(String(sentToFake.body.redirectUrl)).toContain(
      `/semer/retour/${first.id}?from=app`,
    );
    const p = await row(first.id);
    expect(p.status).toBe('PENDING');
    expect(p.commissionAmount).toBeNull();
    expect(Number(p.serviceFeeAmount)).toBe(50);
    expect(Number(p.totalAmount)).toBe(1050);
    expect(Number(p.netAmount)).toBe(1000);
    expect(p.branchId).toBe(branchId);
  });

  it('crée une semence pour un live et pour une église', async () => {
    const live = await api()
      .post('/api/v1/seeds')
      .set(bearer(payer.token))
      .send({ liveId, amount: 500 })
      .expect(201);
    expect(live.body.target).toMatchObject({ type: 'LIVE' });
    const church = await api()
      .post('/api/v1/seeds')
      .set(bearer(payer.token))
      .send({ organizationId: orgId, amount: 500 })
      .expect(201);
    expect(church.body.target).toMatchObject({ type: 'ORGANIZATION' });
  });

  /** Notification au format documenté par FineoPay (sans jeton ni signature). */
  const notif = (
    syncRef: string,
    status: string,
    amount: number,
    extra: Record<string, unknown> = {},
  ) => ({
    syncRef,
    title: 'Semence',
    paylinkCode: `LINK-${syncRef}`,
    reference: `TRX-${syncRef}`,
    clientAccount: '2250700000000',
    amount,
    fees: 30,
    status,
    data: { name: 'Fidèle', phone: 700000000 },
    ...extra,
  });

  it('refuse un jeton invalide ; sans jeton, rien n’est validé sans FineoPay', async () => {
    const body = notif(first.reference, 'success', 1050);
    await callback(body, 'mauvais-jeton').expect(401);
    await callback(body, CALLBACK_TOKEN + 'x').expect(401);
    // Transaction inconnue de FineoPay : notification forgée, rien ne change
    await callback(
      notif(first.reference, 'success', 1050, { reference: 'TRX-FAUX' }),
      null,
    ).expect(503);
    expect((await row(first.id)).status).toBe('PENDING');
  });

  it('refuse un callback dont le montant est incohérent', async () => {
    await callback(notif(first.reference, 'success', 10), null).expect(400);
    expect((await row(first.id)).status).toBe('PENDING');
    const log = await prisma.auditLog.findFirst({
      where: { entityId: first.id, action: 'payment.callback.mismatch' },
    });
    expect(log).not.toBeNull();
  });

  it('ne valide pas si FineoPay ne confirme pas la transaction', async () => {
    fake.state.statusOverride.set(first.reference, 'pending');
    const res = await callback(
      notif(first.reference, 'success', 1050),
      null,
    ).expect(200);
    expect(res.body.ignored).toBe(true);
    expect((await row(first.id)).status).toBe('PENDING');
    fake.state.statusOverride.delete(first.reference);
    await prisma.paymentWebhookEvent.deleteMany({
      where: {
        payload: { path: ['transactionId'], equals: `TX-${first.reference}` },
      },
    });
    await prisma.paymentWebhookEvent.deleteMany({
      where: {
        payload: { path: ['transactionId'], equals: `TRX-${first.reference}` },
      },
    });
  });

  it('ne valide pas une transaction payée sur un autre lien', async () => {
    fake.state.redirectOverride.set(
      first.reference,
      'https://eclesify.com/semer/retour/autre-paiement',
    );
    const res = await callback(
      notif(first.reference, 'success', 1050),
      null,
    ).expect(200);
    expect(res.body.ignored).toBe(true);
    expect((await row(first.id)).status).toBe('PENDING');
    fake.state.redirectOverride.delete(first.reference);
    await prisma.paymentWebhookEvent.deleteMany({
      where: {
        payload: { path: ['transactionId'], equals: `TRX-${first.reference}` },
      },
    });
  });

  it('valide un callback correct : SUCCEEDED, reçu, registre, e-mail', async () => {
    const body = notif(first.reference, 'success', 1050, {
      card: { number: '4242424242424242', cvv: '123' },
    });
    const res = await callback(body, null).expect(200);
    expect(res.body).toMatchObject({ received: true, status: 'SUCCEEDED' });
    const p = await row(first.id);
    expect(p.status).toBe('SUCCEEDED');
    expect(p.paidAt).not.toBeNull();
    expect(p.providerReference).toBe(`TRX-${first.reference}`);
    expect(p.receiptNumber).toMatch(/^REC-\d{6}-[A-Z0-9]{8}$/);
    // Aucune donnée de carte conservée
    expect(JSON.stringify(p.providerPayload)).not.toContain('4242');
    const logs = await prisma.auditLog.findMany({
      where: { entityId: first.id },
    });
    expect(JSON.stringify(logs)).not.toContain('4242');
    expect(logs.map((l) => l.action)).toContain('payment.succeeded');
    // Registre : +1000 reçu par la branche (le fidèle a payé les frais), +50 frais de service plateforme
    const entries = await prisma.ledgerEntry.findMany({
      where: { paymentId: first.id },
    });
    expect(entries.map((e) => Number(e.amount)).sort((a, b) => a - b)).toEqual([
      50, 1000,
    ]);
    // Statut côté fidèle, avec le reçu
    const status = await api()
      .get(`/api/v1/seeds/${first.id}`)
      .set(bearer(payer.token))
      .expect(200);
    expect(status.body.status).toBe('SUCCEEDED');
    expect(status.body.paymentUrl).toBeNull();
    expect(status.body.receipt).toMatchObject({
      number: p.receiptNumber,
      amount: 1050,
      price: 1000,
      serviceFee: 50,
      organization: `Eglise ${tag}`,
    });
    // E-mail de reçu
    await new Promise((r) => setTimeout(r, 300));
    const mails = sent.filter((m) => m.to === `${tag}@example.test`);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain(p.receiptNumber!);
  });

  it('est idempotent : un callback rejoué ne compte qu’une fois', async () => {
    const body = notif(first.reference, 'success', 1050);
    const again = await callback(body, null).expect(200);
    expect(again.body.duplicate).toBe(true);
    // Rejeu avec une autre transaction du même lien : le paiement ne compte qu'une fois
    await callback(
      { ...body, reference: `TRX-${first.reference}-2` },
      null,
    ).expect(200);
    expect(
      await prisma.ledgerEntry.count({ where: { paymentId: first.id } }),
    ).toBe(2);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.filter((m) => m.to === `${tag}@example.test`)).toHaveLength(1);
  });

  it('ne fait jamais revenir en arrière un paiement réussi', async () => {
    await callback(notif(first.reference, 'failed', 1050), null).expect(200);
    const p = await row(first.id);
    expect(p.status).toBe('SUCCEEDED');
  });

  it('enregistre un échec', async () => {
    const res = await seed(2000).expect(201);
    await callback(
      notif(res.body.reference, 'failed', 2100, {
        reason: 'Solde insuffisant',
      }),
      null,
    ).expect(200);
    const status = await api()
      .get(`/api/v1/seeds/${res.body.id}`)
      .set(bearer(payer.token))
      .expect(200);
    expect(status.body).toMatchObject({
      status: 'FAILED',
      receipt: null,
      paymentUrl: null,
    });
    expect(
      await prisma.ledgerEntry.count({ where: { paymentId: res.body.id } }),
    ).toBe(0);
  });

  it('refuse une référence inconnue', async () => {
    await callback(notif('ECL-INCONNU', 'success', 1), null).expect(404);
    await callback({ status: 'success' }, null).expect(400);
  });

  it('ne montre une semence qu’à son auteur', async () => {
    await api()
      .get(`/api/v1/seeds/${first.id}`)
      .set(bearer(stranger.token))
      .expect(404);
    await api().get(`/api/v1/seeds/${first.id}`).expect(401);
  });

  it('liste « Mes semences » avec les reçus', async () => {
    const res = await api()
      .get('/api/v1/me/seeds')
      .set(bearer(payer.token))
      .expect(200);
    const ok = (res.body.items as { id: string; receipt: unknown }[]).find(
      (i) => i.id === first.id,
    );
    expect(ok?.receipt).not.toBeNull();
    const none = await api()
      .get('/api/v1/me/seeds')
      .set(bearer(stranger.token))
      .expect(200);
    expect(none.body.items).toEqual([]);
  });

  it('montre à l’église les semences reçues et les totaux', async () => {
    const sum = await api()
      .get(`/api/v1/organizations/${orgId}/seeds/summary`)
      .set(bearer(treasurer.token))
      .expect(200);
    expect(sum.body).toMatchObject({
      count: 1,
      gross: 1000,
      total: 1050,
      commission: 0,
      serviceFee: 0,
      serviceFeePaidByPayers: 50,
      net: 1000,
      currencyCode: 'XOF',
    });
    const list = await api()
      .get(`/api/v1/organizations/${orgId}/seeds?status=SUCCEEDED`)
      .set(bearer(treasurer.token))
      .expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({
      amount: 1000,
      total: 1050,
      serviceFee: 50,
      feeBearer: 'PAYER',
      net: 1000,
      payer: 'Awa K',
    });
    await api()
      .get(`/api/v1/organizations/${orgId}/seeds/summary`)
      .set(bearer(stranger.token))
      .expect(403);
  });

  it('fait expirer les paiements en attente trop anciens', async () => {
    const old = await seed(700).expect(201);
    const recent = await seed(800).expect(201);
    await prisma.payment.update({
      where: { id: old.body.id },
      data: { createdAt: new Date(Date.now() - 3 * 3_600_000) },
    });
    const n = await app.get(PaymentExpiryService).expireStale();
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await row(old.body.id)).status).toBe('EXPIRED');
    expect((await row(recent.body.id)).status).toBe('PENDING');
    // Un paiement réussi n'expire jamais
    expect((await row(first.id)).status).toBe('SUCCEEDED');
  });

  it('signale proprement une panne de FineoPay (erreur, délai) sans fuite de clé', async () => {
    fake.state.mode = 'error';
    const down = await seed(900).expect(502);
    expect(JSON.stringify(down.body)).not.toContain(API_KEY);
    fake.state.mode = 'slow';
    const slow = await seed(900).expect(502);
    expect(JSON.stringify(slow.body)).not.toContain(API_KEY);
    fake.state.mode = 'ok';
    const failed = await prisma.payment.findMany({
      where: {
        branchId,
        status: 'FAILED',
        failureReason: 'checkout_creation_failed',
      },
    });
    expect(failed.length).toBe(2);
  });

  it('envoie la clé API à FineoPay uniquement dans ses en-têtes', () => {
    expect(fake.checkouts[0].headers['apikey']).toBe(API_KEY);
    expect(fake.checkouts[0].headers['businesscode']).toBe('test_business');
    expect(JSON.stringify(fake.checkouts[0].body)).not.toContain(API_KEY);
  });
});

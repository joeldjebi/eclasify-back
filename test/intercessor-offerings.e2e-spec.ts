import { API_KEY, CALLBACK_TOKEN, FAKE_PORT } from './fineopay-env';
import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import * as http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AccountDeletionService } from '../src/auth/account-deletion.service';
import { TokenService } from '../src/auth/token.service';
import { PaymentCallbackService } from '../src/payments/payment-callback.service';
import { PaymentExpiryService } from '../src/payments/payment-expiry.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PushNotifyService } from '../src/push/push-notify.service';
import { createTestApp, loginSuperAdmin, randomCiPhone } from './helpers';

/** Faux serveur FineoPay : aucun appel réel n'est jamais émis. */
function startFakeFineoPay() {
  const checkouts: Record<string, unknown>[] = [];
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
        checkouts.push(body);
        links.set(String(body.syncRef), {
          amount: Number(body.amount),
          redirectUrl: String(body.redirectUrl),
        });
        return send(200, {
          success: true,
          data: {
            checkoutLink: `https://pay.fake.test/c/${String(body.syncRef)}`,
            linkCode: `LINK-${String(body.syncRef)}`,
          },
        });
      }
      const m = /\/api\/v1\/business\/dev\/transactions\/([^/?]+)/.exec(
        req.url ?? '',
      );
      if (req.method === 'GET' && m) {
        const ref = decodeURIComponent(m[1]);
        const link = links.get(ref.replace(/^TRX-/, ''));
        if (!link) return send(500, { message: 'inconnu' });
        return send(200, {
          success: true,
          data: {
            transaction: {
              reference: ref,
              amount: link.amount,
              fees: 30,
              direction: 'cashin',
              status: 'success',
              payLink: {
                title: 'Offrande',
                inputs: [],
                redirectUrl: link.redirectUrl,
              },
            },
          },
        });
      }
      send(404, { message: 'not found' });
    });
  });
  return { server, checkouts };
}

const letters = (n: number) =>
  Array.from({ length: n }, () =>
    String.fromCharCode(65 + Math.floor(Math.random() * 26)),
  ).join('');

/**
 * Offrandes directes aux intercesseurs, vérification d'identité (KYC) et retraits. Le pays et la
 * devise de ce test sont propres à l'exécution ; tout ce que le fichier crée est supprimé à la fin.
 */
describe('Offrandes aux intercesseurs (e2e, faux serveur FineoPay)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const fake = startFakeFineoPay();
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const tag = `Off${Date.now().toString(36)}`;
  const CB = '/api/v1/payments/fineopay/callback';
  const CUR = `Y${letters(2)}`;
  const PLAIN = `Secret-${tag}-sujet-de-priere`;
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-offering-test-'));
  const selfie = join(dir, 'selfie.jpg');
  const notImage = join(dir, 'faux.jpg');

  let countryId: string;
  let superAdmin: string;
  const users: Record<string, { id: string; token: string }> = {};
  const profiles: Record<string, string> = {};
  const userIds: string[] = [];
  let pushSpy: jest.SpyInstance;
  let requestId: string;
  let requestId2: string;
  const t = (k: string) => users[k].token;

  const makeUser = async (key: string, firstName: string) => {
    const u = await prisma.user.create({
      data: {
        phone: `+225${randomCiPhone()}`,
        firstName,
        lastName: 'Fidele',
        countryId,
      },
    });
    userIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken };
  };

  const becomeIntercessor = async (key: string, verify = true) => {
    const res = await api()
      .post('/api/v1/me/intercessor')
      .set(bearer(t(key)))
      .send({ displayName: `Inter ${key} ${tag}`, bio: 'Je prie.' })
      .expect(201);
    profiles[key] = res.body.id as string;
    if (verify) {
      await api()
        .patch(`/api/v1/admin/intercessors/${profiles[key]}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
    }
  };

  const sendRequest = async (key: string) => {
    const res = await api()
      .post('/api/v1/me/prayer-requests')
      .set(bearer(t(key)))
      .send({ text: PLAIN, toIntercessors: true, intercessorConsent: true })
      .expect(201);
    return res.body.id as string;
  };

  const commit = (key: string, id: string) =>
    api()
      .post(`/api/v1/intercession/requests/${id}/commit`)
      .set(bearer(t(key)))
      .send({ mode: 'DAILY', days: 3, times: ['18:00'] })
      .expect(201);

  const offer = (id: string, body: Record<string, unknown>, who = 'payer') =>
    api()
      .post(`/api/v1/me/prayer-requests/${id}/offerings`)
      .set(bearer(t(who)))
      .send(body);

  const quote = (id: string, q: string, who = 'payer') =>
    api()
      .get(`/api/v1/me/prayer-requests/${id}/offering-quote?${q}`)
      .set(bearer(t(who)));

  const callback = (
    ref: string,
    status: string,
    amount: number,
    reference = `TRX-${ref}`,
  ) =>
    api()
      .post(CB)
      .send({
        syncRef: ref,
        paylinkCode: `LINK-${ref}`,
        reference,
        amount,
        fees: 30,
        status,
      });

  const payment = (id: string) =>
    prisma.payment.findUniqueOrThrow({ where: { id } });

  const walletOf = (key: string) =>
    prisma.wallet.findUnique({ where: { intercessorId: profiles[key] } });

  const entries = async (key: string) => {
    const w = await walletOf(key);
    return w
      ? prisma.ledgerEntry.findMany({
          where: { walletId: w.id },
          orderBy: { createdAt: 'asc' },
        })
      : [];
  };

  const flush = () => new Promise((r) => setTimeout(r, 300));

  const wallet = (key: string) =>
    api()
      .get('/api/v1/me/intercessor/wallet')
      .set(bearer(t(key)));

  const submitKyc = (key: string, file: string | null = selfie, over = {}) => {
    const r = api()
      .post('/api/v1/me/intercessor/kyc')
      .set(bearer(t(key)))
      .field('fullName', over['fullName' as never] ?? 'Abel Kouame Yao')
      .field('idType', 'CNI')
      .field('idNumber', over['idNumber' as never] ?? 'CI0012345678');
    return file ? r.attach('selfie', file) : r;
  };

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=800x600',
      '-frames:v',
      '1',
      selfie,
    ]);
    execFileSync('sh', ['-c', `echo "pas une image" > ${notImage}`]);
    await new Promise<void>((r) =>
      fake.server.listen(FAKE_PORT, '127.0.0.1', r),
    );
    app = await createTestApp();
    prisma = app.get(PrismaService);
    pushSpy = jest.spyOn(app.get(PushNotifyService), 'notifyUsers');
    superAdmin = await loginSuperAdmin(app);
    const iso2 = `Y${letters(1)}`;
    const country = await prisma.country.create({
      data: {
        iso2,
        iso3: `${iso2}X`,
        name: `Pays ${tag}`,
        phoneCode: '+999',
        phoneLength: 10,
        currencyCode: CUR,
        currencySymbol: 'FCFA',
        timezone: 'UTC',
        suggestedAmounts: [500, 1000],
        minAmount: 200,
        maxAmount: 100000,
        offeringServiceFeeRate: 5,
        providerFeesPaidBy: 'PLATFORM', // frais de service Eclesify actifs
        minWithdrawalAmount: 1000,
        withdrawalFeeRate: 2,
        isActive: true,
      },
    });
    countryId = country.id;
    for (const [k, n] of [
      ['payer', 'Awa'],
      ['stranger', 'Zoe'],
      ['ia', 'Abel'],
      ['ib', 'Boaz'],
      ['ic', 'Cyrus'],
      ['id', 'David'],
      ['ie', 'Esther'],
    ]) {
      await makeUser(k, n);
    }
    await becomeIntercessor('ia');
    await becomeIntercessor('ib');
    await becomeIntercessor('ic', false); // profil jamais validé
    await becomeIntercessor('id');
    await becomeIntercessor('ie');
  });

  afterAll(async () => {
    try {
      const profileIds = Object.values(profiles);
      const wallets = await prisma.wallet.findMany({
        where: { intercessorId: { in: profileIds } },
        select: { id: true },
      });
      const walletIds = wallets.map((w) => w.id);
      const pays = await prisma.payment.findMany({
        where: { countryId },
        select: { id: true },
      });
      const payIds = pays.map((p) => p.id);
      const wds = await prisma.withdrawal.findMany({
        where: { walletId: { in: walletIds } },
        select: { id: true },
      });
      const wdIds = wds.map((w) => w.id);
      await prisma.ledgerEntry.deleteMany({
        where: {
          OR: [
            { walletId: { in: walletIds } },
            { paymentId: { in: payIds } },
            { withdrawalId: { in: wdIds } },
          ],
        },
      });
      await prisma.withdrawal.deleteMany({ where: { id: { in: wdIds } } });
      await prisma.wallet.deleteMany({ where: { id: { in: walletIds } } });
      await prisma.paymentWebhookEvent.deleteMany({
        where: {
          provider: 'FINEOPAY',
          payload: { path: ['reference'], string_starts_with: 'TRX-ECL' },
        },
      });
      await prisma.payment.deleteMany({ where: { id: { in: payIds } } });
      await prisma.wallet.deleteMany({
        where: { ownerType: 'PLATFORM', currencyCode: CUR },
      });
      const kycs = await prisma.intercessorKyc.findMany({
        where: { intercessorId: { in: profileIds } },
        select: { selfieMediaId: true },
      });
      await prisma.intercessorKyc.deleteMany({
        where: { intercessorId: { in: profileIds } },
      });
      await prisma.mediaFile.deleteMany({
        where: {
          id: {
            in: kycs.flatMap((k) => (k.selfieMediaId ? [k.selfieMediaId] : [])),
          },
        },
      });
      await prisma.prayerRequest.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.intercessorProfile.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { actorId: { in: userIds } },
            { entityId: { in: [...payIds, ...wdIds] } },
          ],
        },
      });
      await prisma.mediaFile.deleteMany({
        where: { uploadedById: { in: userIds } },
      });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.country.deleteMany({ where: { id: countryId } });
    } catch (error) {
      console.warn(`Nettoyage incomplet : ${String(error)}`);
    }
    pushSpy.mockRestore();
    await app.close();
    await new Promise((r) => fake.server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });

  describe('Éligibilité', () => {
    it('refuse avant l’exaucement, puis sans témoignage', async () => {
      requestId = await sendRequest('payer');
      await commit('ia', requestId);
      await commit('ib', requestId);
      await commit('id', requestId);
      await commit('ie', requestId);
      // un intercesseur qui se retire volontairement
      const mine = await api()
        .get('/api/v1/intercession/commitments')
        .set(bearer(t('id')))
        .expect(200);
      const commitmentId = (mine.body.items ?? mine.body)[0].id as string;
      await api()
        .delete(`/api/v1/intercession/commitments/${commitmentId}`)
        .set(bearer(t('id')))
        .expect(200);

      const detail = await api()
        .get(`/api/v1/me/prayer-requests/${requestId}`)
        .set(bearer(t('payer')))
        .expect(200);
      for (const i of detail.body.intercessors) {
        expect(i.canOffer).toBe(false);
        expect(i.offeredTotal).toBe(0);
      }
      await quote(requestId, `intercessorId=${profiles.ia}&amount=1000`).expect(
        403,
      );
      await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 1000,
      }).expect(403);

      // exaucée mais sans témoignage : toujours refusé
      await api()
        .post(`/api/v1/me/prayer-requests/${requestId}/answered`)
        .set(bearer(t('payer')))
        .send({})
        .expect(200);
      const res = await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 1000,
      }).expect(403);
      expect(JSON.stringify(res.body)).toContain('témoignage');
      expect(fake.checkouts).toHaveLength(0);
    });

    it('autorise après exaucement + témoignage, seulement aux intercesseurs engagés', async () => {
      await api()
        .post(`/api/v1/me/prayer-requests/${requestId}/testimony`)
        .set(bearer(t('payer')))
        .send({
          text: 'Dieu a repondu a ma priere, merci.',
          anonymous: false,
          publicConsent: false,
        })
        .expect(201);
      const detail = await api()
        .get(`/api/v1/me/prayer-requests/${requestId}`)
        .set(bearer(t('payer')))
        .expect(200);
      const byId = new Map<string, { canOffer: boolean }>(
        detail.body.intercessors.map((i: { id: string; canOffer: boolean }) => [
          i.id,
          i,
        ]),
      );
      expect(byId.get(profiles.ia)?.canOffer).toBe(true);
      expect(byId.get(profiles.ib)?.canOffer).toBe(true);
      // retiré volontairement : n'apparaît plus
      expect(byId.has(profiles.id)).toBe(false);

      // non engagé, retiré, profil non validé, demande d'un autre fidèle
      await quote(requestId, `intercessorId=${profiles.ic}&amount=1000`).expect(
        403,
      );
      await quote(requestId, `intercessorId=${profiles.id}&amount=1000`).expect(
        403,
      );
      await quote(
        requestId,
        `intercessorId=${profiles.ia}&amount=1000`,
        'stranger',
      ).expect(404);
      await offer(
        requestId,
        { intercessorId: profiles.ia, amount: 1000 },
        'stranger',
      ).expect(404);
      // à soi-même : un intercesseur ne peut pas offrir sur la demande d'un autre
      await api().get('/api/v1/me/offerings').expect(401);
    });

    it('suspendu : plus d’offrande ; le profil suspendu reste signalé inactif', async () => {
      await api()
        .patch(`/api/v1/admin/intercessors/${profiles.ie}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', note: 'Test' })
        .expect(200);
      await offer(requestId, {
        intercessorId: profiles.ie,
        amount: 1000,
      }).expect(403);
      const detail = await api()
        .get(`/api/v1/me/prayer-requests/${requestId}`)
        .set(bearer(t('payer')))
        .expect(200);
      const ie = detail.body.intercessors.find(
        (i: { id: string }) => i.id === profiles.ie,
      ) as { canOffer: boolean; inactive: boolean };
      expect(ie).toMatchObject({ canOffer: false, inactive: true });
    });
  });

  describe('Devis et création', () => {
    it('devis : le fidèle paie les frais (5 %), l’intercesseur reçoit le montant entier', async () => {
      const res = await quote(
        requestId,
        `intercessorId=${profiles.ia}&amount=1000`,
      ).expect(200);
      expect(res.body).toMatchObject({
        price: 1000,
        serviceFee: 50,
        serviceFeeRate: 5,
        total: 1050,
        net: 1000,
        feeBearer: 'PAYER',
        minAmount: 200,
        currency: CUR,
      });
    });

    it('applique le minimum du pays et refuse les montants non entiers', async () => {
      const low = await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 100,
      }).expect(400);
      expect(JSON.stringify(low.body)).toContain('minimal');
      await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 1000.5,
      }).expect(400);
      await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 500,
        message: 'x'.repeat(281),
      }).expect(400);
      expect(fake.checkouts).toHaveLength(0);
    });

    let first: { id: string; reference: string };

    it('crée un paiement PENDING sans branche, avec le message et l’option anonyme', async () => {
      const res = await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 1000,
        message: 'Merci d’avoir prie pour moi',
        client: 'app',
      }).expect(201);
      expect(res.body).toMatchObject({
        status: 'PENDING',
        amount: 1000,
        serviceFee: 50,
        total: 1050,
        feeBearer: 'PAYER',
        anonymous: false,
        message: 'Merci d’avoir prie pour moi',
        intercessor: { id: profiles.ia },
        prayerRequestId: requestId,
      });
      expect(res.body.paymentUrl).toMatch(
        /^https:\/\/pay\.fake\.test\/c\/ECL-/,
      );
      first = { id: res.body.id, reference: res.body.reference };
      const sent = fake.checkouts[0];
      expect(sent).toMatchObject({ amount: 1050, syncRef: first.reference });
      expect(String(sent.redirectUrl)).toContain(
        `/offrande/retour/${first.id}?from=app`,
      );
      expect(JSON.stringify(sent)).not.toContain(`Inter ia`);
      const p = await payment(first.id);
      expect(p).toMatchObject({
        type: 'INTERCESSOR_OFFERING',
        branchId: null,
        intercessorId: profiles.ia,
        prayerRequestId: requestId,
      });
      expect(Number(p.serviceFeeAmount)).toBe(50);
      expect(Number(p.netAmount)).toBe(1000);
      expect(await entries('ia')).toHaveLength(0);
    });

    it('seul le fidèle voit l’offrande ; elle apparaît dans « Mes offrandes »', async () => {
      await api()
        .get(`/api/v1/me/offerings/${first.id}`)
        .set(bearer(t('stranger')))
        .expect(404);
      await api()
        .get(`/api/v1/me/offerings/${first.id}`)
        .set(bearer(t('ia')))
        .expect(404);
      const mine = await api()
        .get('/api/v1/me/offerings')
        .set(bearer(t('payer')))
        .expect(200);
      expect(mine.body.items.map((i: { id: string }) => i.id)).toContain(
        first.id,
      );
    });

    it('refuse un montant incohérent, ne crédite rien sans confirmation FineoPay', async () => {
      await callback(first.reference, 'success', 10).expect(400);
      await callback(first.reference, 'success', 1050, 'TRX-FAUX').expect(503);
      expect((await payment(first.id)).status).toBe('PENDING');
      expect(await entries('ia')).toHaveLength(0);
    });

    it('callback de succès : portefeuille de l’intercesseur crédité, frais à la plateforme, push', async () => {
      pushSpy.mockClear();
      const res = await callback(first.reference, 'success', 1050).expect(200);
      expect(res.body).toMatchObject({ received: true, status: 'SUCCEEDED' });
      const p = await payment(first.id);
      expect(p.status).toBe('SUCCEEDED');
      expect(p.receiptNumber).toMatch(/^REC-/);
      const w = await walletOf('ia');
      expect(w).toMatchObject({
        ownerType: 'INTERCESSOR',
        branchId: null,
        currencyCode: CUR,
      });
      const rows = await entries('ia');
      expect(rows.map((e) => [e.type, Number(e.amount)])).toEqual([
        ['PAYMENT_RECEIVED', 1000],
      ]);
      const platform = await prisma.ledgerEntry.findMany({
        where: { paymentId: first.id, wallet: { ownerType: 'PLATFORM' } },
      });
      expect(platform.map((e) => Number(e.amount))).toEqual([50]);
      await flush();
      const call = pushSpy.mock.calls.find(
        (c) =>
          (c[1] as { route: string }).route ===
          'eclesify://app/intercession/wallet',
      );
      expect(call?.[0]).toEqual([users.ia.id]);
      expect((call?.[1] as { body: string }).body).toContain('1 000 FCFA');
      expect((call?.[1] as { body: string }).body).toContain('Awa');
    });

    it('rejouer le callback ne crédite pas deux fois', async () => {
      const again = await callback(first.reference, 'success', 1050).expect(
        200,
      );
      expect(again.body.duplicate).toBe(true);
      // même sans l'enregistrement d'événement : le passage SUCCEEDED est conditionnel
      const direct = await app.get(PaymentCallbackService).succeed(first.id, {
        status: 'SUCCEEDED',
        amount: 1050,
      } as never);
      expect(direct.changed).toBe(false);
      expect(await entries('ia')).toHaveLength(1);
      expect(
        await prisma.ledgerEntry.count({ where: { paymentId: first.id } }),
      ).toBe(2);
    });

    it('un échec ne crédite rien ; une offrande abandonnée expire', async () => {
      const failed = await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 500,
      }).expect(201);
      await callback(failed.body.reference as string, 'failed', 525).expect(
        200,
      );
      expect((await payment(failed.body.id as string)).status).toBe('FAILED');

      const abandoned = await offer(requestId, {
        intercessorId: profiles.ib,
        amount: 500,
      }).expect(201);
      await prisma.payment.update({
        where: { id: abandoned.body.id as string },
        data: { createdAt: new Date(Date.now() - 24 * 3_600_000) },
      });
      await app.get(PaymentExpiryService).expireStale();
      expect((await payment(abandoned.body.id as string)).status).toBe(
        'EXPIRED',
      );
      const status = await api()
        .get(`/api/v1/me/offerings/${abandoned.body.id as string}`)
        .set(bearer(t('payer')))
        .expect(200);
      expect(status.body.paymentUrl).toBeNull();
      expect(await entries('ia')).toHaveLength(1);
      expect(await entries('ib')).toHaveLength(0);
    });

    it('offrande anonyme : l’intercesseur voit « Un fidèle » ; plusieurs offrandes, plusieurs intercesseurs', async () => {
      const a = await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 2000,
        anonymous: true,
        message: 'Anonyme',
      }).expect(201);
      await callback(a.body.reference as string, 'success', 2100).expect(200);
      const b = await offer(requestId, {
        intercessorId: profiles.ib,
        amount: 400,
      }).expect(201);
      await callback(b.body.reference as string, 'success', 420).expect(200);

      const w = await wallet('ia').expect(200);
      expect(w.body).toMatchObject({
        currency: CUR,
        balance: 3000,
        available: 3000,
        pending: 0,
        totalReceived: 3000,
      });
      const froms = w.body.offerings.items.map(
        (o: { from: string; amount: number }) => [o.from, o.amount],
      );
      expect(froms).toEqual(
        expect.arrayContaining([
          ['Un fidèle', 2000],
          ['Awa', 1000],
        ]),
      );
      expect(JSON.stringify(w.body.offerings)).not.toContain('Fidele'); // jamais le nom de famille
      // chacun ne voit que son portefeuille
      const other = await wallet('ib').expect(200);
      expect(other.body.balance).toBe(400);
      await wallet('stranger').expect(404);

      const detail = await api()
        .get(`/api/v1/me/prayer-requests/${requestId}`)
        .set(bearer(t('payer')))
        .expect(200);
      const total = (id: string) =>
        detail.body.intercessors.find((i: { id: string }) => i.id === id)
          .offeredTotal as number;
      expect(total(profiles.ia)).toBe(3000);
      expect(total(profiles.ib)).toBe(400);
    });
  });

  describe('Rapports du Super Admin', () => {
    it('les offrandes figurent dans les transactions (bénéficiaire = intercesseur)', async () => {
      const list = await api()
        .get(
          `/api/v1/admin/transactions?type=INTERCESSOR_OFFERING&country=${(await prisma.country.findUniqueOrThrow({ where: { id: countryId } })).iso2}`,
        )
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.total).toBeGreaterThanOrEqual(3);
      const item = list.body.items[0];
      expect(item).toMatchObject({
        type: 'INTERCESSOR_OFFERING',
        organization: null,
        branch: null,
        beneficiary: { kind: 'INTERCESSOR' },
        target: { kind: 'INTERCESSOR' },
      });
      const detail = await api()
        .get(`/api/v1/admin/transactions/${item.id as string}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.ledgerEntries.length).toBeGreaterThan(0);
      const stats = await api()
        .get('/api/v1/admin/transactions/stats?type=INTERCESSOR_OFFERING')
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        stats.body.byType.some(
          (r: { type: string }) => r.type === 'INTERCESSOR_OFFERING',
        ),
      ).toBe(true);
    });

    it('bilan : encaissé, commission plateforme, solde des intercesseurs, écart de contrôle nul', async () => {
      const res = await api()
        .get(`/api/v1/admin/finance/report?currency=${CUR}`)
        .set(bearer(superAdmin))
        .expect(200);
      const cur = res.body.currencies[0];
      expect(cur.currencyCode).toBe(CUR);
      expect(cur.current.inflows.byType.INTERCESSOR_OFFERING).toMatchObject({
        count: 3,
        price: 3400,
        serviceFee: 170,
        total: 3570,
      });
      expect(cur.current.split).toMatchObject({
        ministries: 0,
        intercessors: 3400,
        serviceFee: 170,
      });
      expect(cur.balances.intercessors).toMatchObject({
        total: 3400,
        reserved: 0,
      });
      expect(cur.balances.platform.balance).toBe(170);
      expect(cur.control.ok).toBe(true);
    });
  });

  describe('Vérification d’identité', () => {
    let kycId: string;

    it('retrait refusé sans vérification d’identité', async () => {
      const res = await api()
        .post('/api/v1/me/intercessor/withdrawals')
        .set(bearer(t('ia')))
        .send({
          amount: 1000,
          phone: '+2250700000001',
          operator: 'Orange Money',
        })
        .expect(403);
      expect(JSON.stringify(res.body)).toContain('identité');
      const profile = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('ia')))
        .expect(200);
      expect(profile.body.kycStatus).toBeNull();
      expect(profile.body.wallet).toMatchObject({
        balance: 3000,
        available: 3000,
      });
      const state = await api()
        .get('/api/v1/me/intercessor/kyc')
        .set(bearer(t('ia')))
        .expect(200);
      expect(state.body).toEqual({ status: null });
    });

    it('contrôle les champs, le fichier et le profil', async () => {
      await submitKyc('ia', null).expect(400); // selfie manquant
      await submitKyc('ia', notImage).expect(400); // pas une image
      await submitKyc('ia', selfie, { fullName: 'A' }).expect(400);
      await submitKyc('ia', selfie, { idNumber: '1' }).expect(400);
      await submitKyc('ic').expect(403); // profil non validé
      await submitKyc('stranger').expect(404);
    });

    it('soumission : PENDING, numéro chiffré en base, selfie privé', async () => {
      const res = await submitKyc('ia').expect(200);
      expect(res.body).toMatchObject({
        status: 'PENDING',
        fullName: 'Abel Kouame Yao',
        idType: 'CNI',
        hasSelfie: true,
      });
      expect(res.body.idNumber).toMatch(/^•+5678$/);
      expect(JSON.stringify(res.body)).not.toMatch(/https?:\/\//);
      const k = await prisma.intercessorKyc.findUniqueOrThrow({
        where: { intercessorId: profiles.ia },
        include: { selfie: true },
      });
      kycId = k.id;
      expect(k.idNumberEnc.startsWith('v1.')).toBe(true);
      expect(k.idNumberEnc).not.toContain('CI0012345678');
      expect(k.selfie?.mimeType).toBe('image/jpeg');
      expect(k.selfie?.originalPath).toContain(
        `intercessors/${profiles.ia}/kyc/`,
      );
      // jamais d'URL publique : ni sur le profil, ni dans la file du Super Admin
      const profile = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('ia')))
        .expect(200);
      expect(profile.body.kycStatus).toBe('PENDING');
      expect(JSON.stringify(profile.body)).not.toContain(
        k.selfie!.originalPath,
      );
      await api()
        .get('/api/v1/admin/intercessor-kyc')
        .set(bearer(t('payer')))
        .expect(403);
      const queue = await api()
        .get('/api/v1/admin/intercessor-kyc?status=PENDING&q=Abel')
        .set(bearer(superAdmin))
        .expect(200);
      expect(queue.body.items.map((i: { id: string }) => i.id)).toContain(
        kycId,
      );
      expect(JSON.stringify(queue.body)).not.toContain('CI0012345678');
      expect(JSON.stringify(queue.body)).not.toContain(k.selfie!.originalPath);
    });

    it('le Super Admin seul voit le numéro en clair et le selfie par lien signé (accès audité)', async () => {
      await api()
        .get(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(t('ia')))
        .expect(403);
      const res = await api()
        .get(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'PENDING',
        fullName: 'Abel Kouame Yao',
        idNumber: 'CI0012345678',
      });
      expect(res.body.selfieUrl).toMatch(/expires=\d+/);
      const url = new URL(res.body.selfieUrl as string);
      const img = await api()
        .get(url.pathname + url.search)
        .expect(200);
      expect(img.headers['content-type']).toContain('image/jpeg');
      // lien falsifié : refusé
      await api().get(`${url.pathname}?expires=1&signature=x`).expect(403);
      const log = await prisma.auditLog.findFirst({
        where: { action: 'intercessor_kyc.read', entityId: kycId },
      });
      expect(log).not.toBeNull();
    });

    it('retrait encore refusé tant que la vérification est en attente', async () => {
      const res = await api()
        .post('/api/v1/me/intercessor/withdrawals')
        .set(bearer(t('ia')))
        .send({
          amount: 1000,
          phone: '+2250700000001',
          operator: 'Orange Money',
        })
        .expect(403);
      expect(JSON.stringify(res.body)).toContain('examen');
    });

    it('refus avec motif, nouvelle soumission, puis validation', async () => {
      await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED' })
        .expect(400); // motif obligatoire
      await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .send({ status: 'PENDING' })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(t('ia')))
        .send({ status: 'VERIFIED' })
        .expect(403);
      await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED', note: 'Selfie flou' })
        .expect(200);
      const mine = await api()
        .get('/api/v1/me/intercessor/kyc')
        .set(bearer(t('ia')))
        .expect(200);
      expect(mine.body).toMatchObject({
        status: 'REJECTED',
        note: 'Selfie flou',
      });
      await api()
        .post('/api/v1/me/intercessor/withdrawals')
        .set(bearer(t('ia')))
        .send({ amount: 1000, phone: '+2250700000001', operator: 'Wave' })
        .expect(403);
      // une décision déjà prise ne se rejoue pas
      await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(409);

      const oldSelfie = (
        await prisma.intercessorKyc.findUniqueOrThrow({
          where: { id: kycId },
          select: { selfieMediaId: true },
        })
      ).selfieMediaId;
      await submitKyc('ia').expect(200);
      const k = await prisma.intercessorKyc.findUniqueOrThrow({
        where: { id: kycId },
      });
      expect(k).toMatchObject({
        status: 'PENDING',
        note: null,
        reviewedAt: null,
      });
      expect(k.selfieMediaId).not.toBe(oldSelfie);
      expect(await prisma.mediaFile.count({ where: { id: oldSelfie! } })).toBe(
        0,
      );

      pushSpy.mockClear();
      const ok = await api()
        .patch(`/api/v1/admin/intercessor-kyc/${kycId}`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      expect(ok.body.status).toBe('VERIFIED');
      await flush();
      expect(pushSpy).toHaveBeenCalled();
      // identité vérifiée : plus de nouvelle soumission
      await submitKyc('ia').expect(409);
    });
  });

  describe('Retraits', () => {
    const body = (amount: number, over = {}) => ({
      amount,
      phone: '+2250700000001',
      operator: 'Orange Money',
      ...over,
    });
    const withdraw = (amount: number, who = 'ia', over = {}) =>
      api()
        .post('/api/v1/me/intercessor/withdrawals')
        .set(bearer(t(who)))
        .send(body(amount, over));
    const ledgerTypes = async (withdrawalId: string) =>
      (
        await prisma.ledgerEntry.findMany({
          where: { withdrawalId },
          orderBy: { createdAt: 'asc' },
        })
      ).map((e) => `${e.type}:${Number(e.amount)}`);
    let w1: string;

    it('contrôle le montant, le numéro et le solde', async () => {
      await withdraw(500).expect(400); // minimum du pays 1000
      await withdraw(1000, 'ia', { phone: '0700000001' }).expect(400);
      await withdraw(99999).expect(400); // solde insuffisant
      await withdraw(1000, 'ib').expect(403); // pas d'identité vérifiée
      const q = await api()
        .get('/api/v1/me/intercessor/withdrawals/quote?amount=1000')
        .set(bearer(t('ia')))
        .expect(200);
      expect(q.body).toMatchObject({
        amount: 1000,
        feeRate: 2,
        fee: 20,
        net: 980,
      });
    });

    it('réserve le montant ; une seule demande active à la fois', async () => {
      const res = await withdraw(1000).expect(201);
      expect(res.body).toMatchObject({
        status: 'REQUESTED',
        amount: 1000,
        feeAmount: 20,
        netAmount: 980,
        operator: 'Orange Money',
      });
      expect(res.body.destination).not.toContain('0700000001');
      w1 = res.body.id as string;
      expect(await ledgerTypes(w1)).toEqual(['WITHDRAWAL:-1000']);
      const row = await prisma.withdrawal.findUniqueOrThrow({
        where: { id: w1 },
      });
      expect(row.holderName).toBe('Abel Kouame Yao');
      expect(row.method).toBe('MOBILE_MONEY');
      const w = await wallet('ia').expect(200);
      expect(w.body).toMatchObject({
        balance: 3000,
        available: 2000,
        pending: 1000,
      });
      await withdraw(1000).expect(409);
    });

    it('annulation : tant qu’en attente, une seule contre-passation, jamais par un autre', async () => {
      await api()
        .delete(`/api/v1/me/intercessor/withdrawals/${w1}`)
        .set(bearer(t('ib')))
        .expect(404);
      await api()
        .delete(`/api/v1/me/intercessor/withdrawals/${w1}`)
        .set(bearer(t('ia')))
        .expect(200);
      await api()
        .delete(`/api/v1/me/intercessor/withdrawals/${w1}`)
        .set(bearer(t('ia')))
        .expect(409);
      expect(await ledgerTypes(w1)).toEqual([
        'WITHDRAWAL:-1000',
        'WITHDRAWAL_REVERSAL:1000',
      ]);
      const w = await wallet('ia').expect(200);
      expect(w.body).toMatchObject({
        balance: 3000,
        available: 3000,
        pending: 0,
      });
    });

    it('la demande apparaît chez le Super Admin avec l’intercesseur et l’état de la vérification', async () => {
      const res = await withdraw(1000).expect(201);
      w1 = res.body.id as string;
      const list = await api()
        .get(`/api/v1/admin/withdrawals?owner=INTERCESSOR&q=Inter ia ${tag}`)
        .set(bearer(superAdmin))
        .expect(200);
      const item = list.body.items.find((i: { id: string }) => i.id === w1);
      expect(item).toMatchObject({
        ownerType: 'INTERCESSOR',
        organization: null,
        branch: null,
        beneficiary: `Intercesseur Inter ia ${tag}`,
        holderName: 'Abel Kouame Yao',
        intercessor: {
          id: profiles.ia,
          kycStatus: 'VERIFIED',
          kyc: { fullName: 'Abel Kouame Yao' },
        },
      });
      const detail = await api()
        .get(`/api/v1/admin/withdrawals/${w1}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.wallet).toMatchObject({
        balance: 3000,
        reserved: 1000,
      });
      // les retraits d'intercesseurs ne se mélangent pas à ceux des ministères
      const orgs = await api()
        .get('/api/v1/admin/withdrawals?owner=BRANCH')
        .set(bearer(superAdmin))
        .expect(200);
      expect(orgs.body.items.map((i: { id: string }) => i.id)).not.toContain(
        w1,
      );
    });

    it('refus : contre-passation unique, jamais rejouée ; le motif est tracé', async () => {
      pushSpy.mockClear();
      await api()
        .post(`/api/v1/admin/withdrawals/${w1}/reject`)
        .set(bearer(superAdmin))
        .send({ reason: 'Numéro incorrect' })
        .expect(200);
      await api()
        .post(`/api/v1/admin/withdrawals/${w1}/reject`)
        .set(bearer(superAdmin))
        .send({ reason: 'Encore' })
        .expect(409);
      await api()
        .post(`/api/v1/admin/withdrawals/${w1}/pay`)
        .set(bearer(superAdmin))
        .send({ providerReference: 'MM-0000' })
        .expect(409);
      expect(await ledgerTypes(w1)).toEqual([
        'WITHDRAWAL:-1000',
        'WITHDRAWAL_REVERSAL:1000',
      ]);
      await flush();
      const mine = await wallet('ia').expect(200);
      expect(mine.body.withdrawals[0]).toMatchObject({
        id: w1,
        status: 'REJECTED',
        reason: 'Numéro incorrect',
      });
      expect(pushSpy).toHaveBeenCalled();
    });

    it('approuvé puis payé : frais de retrait collectés par la plateforme, aucun appel FineoPay sortant', async () => {
      const before = fake.checkouts.length;
      const res = await withdraw(1000).expect(201);
      const id = res.body.id as string;
      // annulation impossible une fois la demande examinée
      await api()
        .post(`/api/v1/admin/withdrawals/${id}/approve`)
        .set(bearer(superAdmin))
        .expect(200);
      await api()
        .delete(`/api/v1/me/intercessor/withdrawals/${id}`)
        .set(bearer(t('ia')))
        .expect(409);
      await api()
        .post(`/api/v1/admin/withdrawals/${id}/pay`)
        .set(bearer(superAdmin))
        .send({ providerReference: 'MM-12345' })
        .expect(200);
      expect(await ledgerTypes(id)).toEqual([
        'WITHDRAWAL:-1000',
        'PLATFORM_COMMISSION:20',
      ]);
      const fee = await prisma.ledgerEntry.findMany({
        where: { withdrawalId: id, wallet: { ownerType: 'PLATFORM' } },
      });
      expect(fee.map((e) => [e.type, Number(e.amount)])).toEqual([
        ['PLATFORM_COMMISSION', 20],
      ]);
      expect(fake.checkouts.length).toBe(before); // aucun transfert sortant
      const w = await wallet('ia').expect(200);
      expect(w.body).toMatchObject({
        balance: 2000,
        available: 2000,
        pending: 0,
      });
    });

    it('échec du versement : contre-passation unique', async () => {
      const res = await withdraw(1000).expect(201);
      const id = res.body.id as string;
      await api()
        .post(`/api/v1/admin/withdrawals/${id}/approve`)
        .set(bearer(superAdmin))
        .expect(200);
      await api()
        .post(`/api/v1/admin/withdrawals/${id}/fail`)
        .set(bearer(superAdmin))
        .send({ reason: 'Compte invalide' })
        .expect(200);
      await api()
        .post(`/api/v1/admin/withdrawals/${id}/fail`)
        .set(bearer(superAdmin))
        .send({ reason: 'Encore' })
        .expect(409);
      expect(await ledgerTypes(id)).toEqual([
        'WITHDRAWAL:-1000',
        'WITHDRAWAL_REVERSAL:1000',
      ]);
    });

    it('bilan final : encaissé − retraits versés = soldes, écart nul', async () => {
      const res = await api()
        .get(`/api/v1/admin/finance/report?currency=${CUR}`)
        .set(bearer(superAdmin))
        .expect(200);
      const cur = res.body.currencies[0];
      expect(cur.current.outflows.withdrawalsPaid).toMatchObject({
        count: 1,
        gross: 1000,
        fees: 20,
        net: 980,
      });
      expect(cur.current.split.withdrawalFees).toBe(20);
      expect(cur.balances.intercessors.total).toBe(2400); // 3400 − 1000 retiré
      expect(cur.balances.platform.balance).toBe(190); // 170 + 20
      expect(cur.control.ok).toBe(true);
      expect(cur.control.gap).toBe(0);
    });

    it('suspendu : plus de retrait ni d’offrande, mais le solde reste visible', async () => {
      await api()
        .patch(`/api/v1/admin/intercessors/${profiles.ia}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', note: 'Enquête' })
        .expect(200);
      await withdraw(1000).expect(403);
      await offer(requestId, {
        intercessorId: profiles.ia,
        amount: 500,
      }).expect(403);
      const w = await wallet('ia').expect(200);
      expect(w.body).toMatchObject({ balance: 2000, canWithdraw: false });
      const profile = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('ia')))
        .expect(200);
      expect(profile.body.wallet.balance).toBe(2000);
    });
  });

  describe('Régressions des flux existants', () => {
    it('un paiement sans bénéficiaire ou avec deux bénéficiaires est refusé par la base', async () => {
      await expect(
        prisma.payment.create({
          data: {
            reference: `ECL-CHK-${tag}`,
            type: 'INTERCESSOR_OFFERING',
            amount: 1000,
            currencyCode: CUR,
            countryId,
          },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.payment.create({
          data: {
            reference: `ECL-CHK2-${tag}`,
            type: 'SEED',
            amount: 1000,
            currencyCode: CUR,
            countryId,
            intercessorId: profiles.ib,
          },
        }),
      ).rejects.toThrow();
    });

    it('une demande de la cible « page de retour » reste propre à son type', async () => {
      // un second sujet exaucé : l'API refuse toujours une offrande sans témoignage
      requestId2 = await sendRequest('payer');
      await commit('ib', requestId2);
      await api()
        .post(`/api/v1/me/prayer-requests/${requestId2}/answered`)
        .set(bearer(t('payer')))
        .send({})
        .expect(200);
      await offer(requestId2, {
        intercessorId: profiles.ib,
        amount: 500,
      }).expect(403);
    });
  });

  describe('Suppression de compte', () => {
    it('refusée tant que le portefeuille contient un solde ; sans portefeuille, le profil disparaît', async () => {
      const deletion = app.get(AccountDeletionService);
      await expect(deletion.assertDeletable(users.ia.id)).rejects.toMatchObject(
        {
          response: { code: 'INTERCESSOR_BALANCE' },
        },
      );
      await deletion.anonymize(users.ie.id, { trigger: 'immediate' });
      expect(
        await prisma.intercessorProfile.count({ where: { id: profiles.ie } }),
      ).toBe(0);
    });
  });

  it('la clé d’API ne fuit jamais', () => {
    expect(JSON.stringify(fake.checkouts)).not.toContain(API_KEY);
    expect(CALLBACK_TOKEN).toBeTruthy();
  });
});

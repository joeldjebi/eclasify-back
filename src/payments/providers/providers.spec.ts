/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/unbound-method -- mocks jest */
import {
  BadRequestException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { PaymentProvider as Code, Prisma } from '../../generated/prisma/client';
import { PaymentCallbackService } from '../payment-callback.service';
import { SeedsService } from '../seeds.service';
import { ServiceFeeService } from '../service-fee.service';
import { serviceFeeRateFor } from '../service-fee';
import { ShopOrdersService } from '../../shop/shop-orders.service';
import { CountriesService } from '../../countries/countries.service';
import { FineoPayLinkProvider } from './fineopay-link.provider';
import {
  buildInitiateBody,
  DEFAULT_CHANNELS,
  hmacSha256Hex,
  parseBalances,
  parseChannels,
  parseInitiateResponse,
  parsePspNotification,
  verifyPspSignature,
} from './fineopay-psp.adapter';
import { FineoPayPspClient } from './fineopay-psp.client';
import { FineoPayPspProvider } from './fineopay-psp.provider';
import { PaymentProviderRegistry } from './payment-provider.registry';
import { ProviderUserError } from './payment-provider';
import { PspAdminService } from './psp-admin.service';
import { PspWebhookService } from './psp-webhook.service';

const D = (n: number) => new Prisma.Decimal(n);
const SECRET = 'whsec-test-0123456789';
const BASE = 'http://127.0.0.1:1/api/v1';

function configOf(extra: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    NODE_ENV: 'test',
    FINEOPAY_PSP_BASE_URL: BASE,
    FINEOPAY_PSP_API_KEY: 'psp-key-never-leaks',
    FINEOPAY_PSP_ENVIRONMENT: 'sandbox',
    FINEOPAY_PSP_WEBHOOK_SECRET: SECRET,
    FINEOPAY_TIMEOUT_MS: 1000,
    FINEOPAY_PENDING_TTL_MINUTES: 120,
    PUBLIC_WEB_URL: 'https://w.test',
    PUBLIC_API_URL: 'https://a.test',
    ...extra,
  };
  return { get: (k: string) => values[k], getOrThrow: () => 's' } as never;
}

const CHANNELS_BODY = {
  success: true,
  data: {
    channels: [
      {
        code: 'orange_money',
        name: 'Orange Money',
        type: 'mobile_money',
        isActive: true,
      },
      { code: 'wave', name: 'Wave', type: 'mobile_money', isActive: true },
      { code: 'visa', name: 'Visa', type: 'card', isActive: true },
      { code: 'mastercard', name: 'Mastercard', type: 'card', isActive: false },
      {
        code: 'bank_transfer',
        name: 'Virement',
        type: 'bank',
        isActive: false,
      },
      {
        code: 'instant_transfer',
        name: 'Instant',
        type: 'bank',
        isActive: true,
      },
    ],
  },
};
const INITIATE_BODY = {
  success: true,
  transactionId: 'TX-1',
  reference: 'R',
  merchantReference: 'ECL-X',
  status: 'PENDING',
  amount: 10500,
  currency: 'XOF',
  environment: 'sandbox',
  partner: 'wave',
  partnerTransactionId: 'PT-9',
  validationData: [{ method: 'link', data: 'https://pay.test/abc' }],
  createdAt: '2026-12-18T10:00:00Z',
};

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
const original = global.fetch;

/** Faux fetch : route → réponse JSON simulée (conforme à la documentation). */
function fakeFetch(routes: Record<string, { status?: number; body: unknown }>) {
  calls = [];
  global.fetch = jest.fn((url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const path = String(url).replace(BASE, '');
    const key = `${init.method} ${path}`;
    const r = routes[key];
    if (!r) return Promise.resolve(new Response('{}', { status: 404 }));
    return Promise.resolve(
      new Response(JSON.stringify(r.body), { status: r.status ?? 200 }),
    );
  }) as never;
}
afterEach(() => {
  global.fetch = original;
});

function psp(extra: Record<string, unknown> = {}) {
  const client = new FineoPayPspClient(configOf(extra));
  return { client, provider: new FineoPayPspProvider(client, configOf(extra)) };
}

// ── Interface et registre ──

describe('registre des agrégateurs', () => {
  const link = new FineoPayLinkProvider({ isConfigured: () => true } as never);
  const { provider } = psp();
  const reg = new PaymentProviderRegistry(link, provider);

  it('FINEOPAY_LINK par défaut, un code = un agrégateur', () => {
    expect(reg.get(undefined).code).toBe(Code.FINEOPAY_LINK);
    expect(reg.forCountry({}).code).toBe(Code.FINEOPAY_LINK);
    expect(reg.forCountry({ paymentProvider: Code.FINEOPAY_PSP }).code).toBe(
      Code.FINEOPAY_PSP,
    );
    expect(reg.codes().sort()).toEqual(['FINEOPAY_LINK', 'FINEOPAY_PSP']);
  });

  it('le registre réduit (rétrocompatibilité) ne connaît que FineoPay Lien', () => {
    const legacy = PaymentProviderRegistry.legacy({} as never);
    expect(legacy.get(Code.FINEOPAY_LINK).requiresChannel).toBe(false);
    expect(() => legacy.get(Code.FINEOPAY_PSP)).toThrow();
  });
});

describe('FineoPay Lien réemballé', () => {
  it('mêmes appels : createCheckout, fetchStatus ; aucun canal ni solde', async () => {
    const client = {
      isConfigured: () => true,
      createCheckout: jest.fn().mockResolvedValue({
        paymentUrl: 'https://p.test/x',
        providerReference: 'L1',
      }),
      fetchStatus: jest.fn().mockResolvedValue({ status: 'PENDING' }),
    };
    const p = new FineoPayLinkProvider(client as never);
    const res = await p.createPayment({
      reference: 'R',
      amount: 500,
      currency: 'XOF',
      description: 'd',
      returnUrl: 'https://r',
      callbackUrl: 'https://c',
      channel: 'ignored',
      payer: {},
    });
    expect(res).toEqual({
      checkoutUrl: 'https://p.test/x',
      providerReference: 'L1',
    });
    expect(client.createCheckout).toHaveBeenCalledWith({
      amount: 500,
      currency: 'XOF',
      reference: 'R',
      description: 'd',
      returnUrl: 'https://r',
      callbackUrl: 'https://c',
      payer: {},
    });
    await p.fetchStatus('TRX1');
    expect(client.fetchStatus).toHaveBeenCalledWith('TRX1');
    expect(await p.listChannels()).toEqual([]);
    expect(await p.getBalances()).toBeNull();
  });

  it('notification : sans jeton = signal ; jeton présenté = le bon', () => {
    const p = new FineoPayLinkProvider(
      {} as never,
      {
        get: () => 'secret-token-0123456789',
      } as never,
    );
    expect(
      p.authenticateNotification({ headers: {}, query: {}, body: {} }),
    ).toBe(true);
    expect(
      p.authenticateNotification({
        headers: { 'x-callback-token': 'secret-token-0123456789' },
        query: {},
        body: {},
      }),
    ).toBe(true);
    expect(
      p.authenticateNotification({
        headers: { 'x-callback-token': 'mauvais' },
        query: {},
        body: {},
      }),
    ).toBe(false);
  });
});

// ── PSP : adaptateur ──

describe('adaptateur PSP', () => {
  it('construit le corps de /payments/initiate (workflow in_app)', () => {
    expect(
      buildInitiateBody({
        reference: 'ECL-X',
        amount: 10500,
        currency: 'XOF',
        countryIso2: 'CI',
        channel: 'wave',
        description: 'Semence',
        returnUrl: 'https://w.test/semer/retour/p1',
        callbackUrl: 'https://a.test/cb',
        payer: { name: 'Awa', phone: '+2250700000000' },
      }),
    ).toEqual({
      merchantReference: 'ECL-X',
      amount: 10500,
      currency: 'XOF',
      channel: 'wave',
      country: 'CI',
      customer: { phoneNumber: '+2250700000000', name: 'Awa' },
      description: 'Semence',
      metadata: { source: 'eclesify' },
      workflow: 'in_app',
      successRedirectUrl: 'https://w.test/semer/retour/p1',
      failedRedirectUrl: 'https://w.test/semer/retour/p1',
    });
  });

  it('lit la réponse de création : lien https, sinon données exposées', () => {
    expect(parseInitiateResponse(INITIATE_BODY)).toMatchObject({
      providerReference: 'TX-1',
      partnerTransactionId: 'PT-9',
      checkoutUrl: 'https://pay.test/abc',
      validationData: [],
    });
    const ussd = parseInitiateResponse({
      transactionId: 'TX-2',
      validationData: [{ method: 'ussd', data: '*144#' }],
    });
    expect(ussd?.checkoutUrl).toBeUndefined();
    expect(ussd?.validationData).toEqual([{ method: 'ussd', data: '*144#' }]);
    expect(
      parseInitiateResponse({
        transactionId: 'T',
        validationData: [{ method: 'link', data: 'http://x' }],
      })?.checkoutUrl,
    ).toBeUndefined();
    expect(parseInitiateResponse({})).toBeNull();
  });

  it('canaux : seulement les ACTIFS Mobile Money ou carte', () => {
    expect(parseChannels(CHANNELS_BODY)).toEqual([
      { code: 'orange_money', name: 'Orange Money', type: 'mobile_money' },
      { code: 'wave', name: 'Wave', type: 'mobile_money' },
      { code: 'visa', name: 'Visa', type: 'card' },
    ]);
  });

  it('solde et webhook', () => {
    expect(
      parseBalances({
        data: [
          {
            currency: 'xof',
            available: 1000,
            ledger: 1200,
            accountId: 'a',
            updatedAt: 'z',
          },
        ],
      }),
    ).toEqual([
      { currency: 'XOF', available: 1000, ledger: 1200, updatedAt: 'z' },
    ]);
    expect(
      parsePspNotification({
        event: 'payment.cancelled',
        transactionId: 'TX-1',
        merchantReference: 'ECL-X',
        status: 'cancelled',
        amount: 10500,
        currency: 'XOF',
        customerPhone: '+22507',
      }),
    ).toMatchObject({
      status: 'FAILED',
      reference: 'ECL-X',
      providerReference: 'TX-1',
      amount: 10500,
    });
  });
});

describe('signature du webhook', () => {
  const payload = {
    event: 'payment.completed',
    transactionId: 'TX-1',
    merchantReference: 'ECL-X',
    status: 'completed',
    amount: 10500,
    currency: 'XOF',
    customerPhone: '+2250700000000',
    timestamp: '2026-12-18T10:00:00Z',
  };
  const sign = (data: unknown) =>
    `sha256=${hmacSha256Hex(SECRET, JSON.stringify(data))}`;

  it('valide : payload sans le champ signature, ou avec', () => {
    expect(
      verifyPspSignature({ ...payload, signature: sign(payload) }, SECRET),
    ).toBe(true);
    const withField = { ...payload, signature: 'x' };
    expect(
      verifyPspSignature({ ...withField, signature: sign(withField) }, SECRET),
    ).toBe(false); // la signature ne peut pas se couvrir elle-même
    expect(verifyPspSignature(payload, SECRET, sign(payload))).toBe(true); // en-tête
    expect(
      verifyPspSignature(
        payload,
        SECRET,
        hmacSha256Hex(SECRET, JSON.stringify(payload)),
      ),
    ).toBe(true); // sans préfixe
  });

  it('corps brut : signature vérifiée sur les octets reçus, quel que soit l’ordre des champs', () => {
    // FineoPay envoie les champs dans un autre ordre que notre objet analysé
    const raw = `{"currency":"XOF","amount":10500,"event":"payment.completed","transactionId":"TX-1","merchantReference":"ECL-X","status":"completed","customerPhone":"+2250700000000","timestamp":"2026-12-18T10:00:00Z"}`;
    const header = `sha256=${hmacSha256Hex(SECRET, raw)}`;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(verifyPspSignature(parsed, SECRET, header, raw)).toBe(true);
    // Sans le corps brut, la re-sérialisation (autre ordre) ne correspond pas
    expect(verifyPspSignature(parsed, SECRET, header)).toBe(
      JSON.stringify(parsed) === raw,
    );
    // Corps brut altéré (et donc objet analysé altéré) : refusé
    const altered = raw.replace('10500', '99999');
    expect(
      verifyPspSignature(
        JSON.parse(altered) as Record<string, unknown>,
        SECRET,
        header,
        altered,
      ),
    ).toBe(false);
  });

  it('invalide, absente, secret absent ou mauvais, longueur différente', () => {
    expect(
      verifyPspSignature(
        { ...payload, signature: sign({ ...payload, amount: 1 }) },
        SECRET,
      ),
    ).toBe(false);
    expect(verifyPspSignature(payload, SECRET)).toBe(false);
    expect(
      verifyPspSignature({ ...payload, signature: sign(payload) }, undefined),
    ).toBe(false);
    expect(
      verifyPspSignature(
        { ...payload, signature: sign(payload) },
        'autre-secret-00',
      ),
    ).toBe(false);
    expect(
      verifyPspSignature({ ...payload, signature: 'sha256=abc' }, SECRET),
    ).toBe(false);
  });
});

// ── PSP : client ──

describe('client PSP (réponses simulées)', () => {
  it('création : en-têtes, corps, aucun secret dans le corps ; lien de redirection', async () => {
    fakeFetch({
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
    });
    const { provider } = psp();
    const res = await provider.createPayment({
      reference: 'ECL-X',
      amount: 10500,
      currency: 'XOF',
      countryIso2: 'CI',
      channel: 'wave',
      description: 'Semence',
      returnUrl: 'https://w.test/semer/retour/p1',
      callbackUrl: 'https://a.test/cb',
      payer: {},
    });
    expect(res.checkoutUrl).toBe('https://pay.test/abc');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/payments/initiate`);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('psp-key-never-leaks');
    expect(headers['x-environment']).toBe('sandbox');
    expect(headers['content-type']).toBe('application/json');
    const body = JSON.parse(calls[0].init.body as string);
    expect(body).toMatchObject({
      workflow: 'in_app',
      channel: 'wave',
      merchantReference: 'ECL-X',
    });
    expect(JSON.stringify(body)).not.toContain('psp-key-never-leaks');
  });

  it('erreurs PSP traduites en messages lisibles', async () => {
    fakeFetch({
      'POST /payments/initiate': {
        status: 400,
        body: { success: false, error: { code: 'INVALID_PHONE_NUMBER' } },
      },
    });
    const { provider } = psp();
    const err = await provider
      .createPayment({
        reference: 'R',
        amount: 1,
        currency: 'XOF',
        description: 'd',
        returnUrl: 'https://r',
        callbackUrl: 'https://c',
        channel: 'wave',
        payer: {},
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderUserError);
    expect((err as ProviderUserError).userMessage).toContain('numéro');
    expect(String((err as Error).message)).not.toContain('psp-key');
  });

  it('statut, solde (GET) et canaux sans clé', async () => {
    fakeFetch({
      'GET /payments/TX-1/status': {
        body: {
          data: {
            transactionId: 'TX-1',
            merchantReference: 'ECL-X',
            status: 'completed',
            amount: 10500,
            currency: 'XOF',
          },
        },
      },
      'GET /balances': {
        body: {
          data: [
            {
              currency: 'XOF',
              available: 5,
              ledger: 6,
              accountId: 'a',
              updatedAt: 'z',
            },
          ],
        },
      },
      'GET /channels': { body: CHANNELS_BODY },
    });
    const { provider } = psp();
    expect(await provider.fetchStatus('TX-1')).toMatchObject({
      status: 'SUCCEEDED',
      amount: 10500,
      reference: 'ECL-X',
    });
    expect(await provider.getBalances()).toEqual([
      { currency: 'XOF', available: 5, ledger: 6, updatedAt: 'z' },
    ]);
    await provider.listChannels();
    const channelsCall = calls.find((c) => c.url.endsWith('/channels'))!;
    expect(
      (channelsCall.init.headers as Record<string, string>)['x-api-key'],
    ).toBeUndefined();
  });

  it('AUCUN transfert sortant : routes /transfers et /payout refusées, jamais appelées', async () => {
    fakeFetch({});
    const client = new FineoPayPspClient(configOf());
    const call = (
      client as unknown as {
        call: (m: string, p: string, b?: unknown) => Promise<unknown>;
      }
    ).call.bind(client);
    for (const path of [
      '/transfers',
      '/transfers/initiate',
      '/payout',
      '/payouts',
      '/payments/TX/refund',
    ]) {
      await expect(call('POST', path, {})).rejects.toThrow('non autorisée');
    }
    expect(global.fetch).not.toHaveBeenCalled();
    // et tout le parcours nominal ne touche jamais un transfert
    fakeFetch({
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
      'GET /payments/TX-1/status': { body: { status: 'pending' } },
      'GET /balances': { body: { data: [] } },
      'GET /channels': { body: CHANNELS_BODY },
      'POST /webhooks': {
        status: 201,
        body: { success: true, data: { id: 'w1', webhookUrl: 'u' } },
      },
    });
    const { provider } = psp();
    await provider.createPayment({
      reference: 'R',
      amount: 1,
      currency: 'XOF',
      description: 'd',
      returnUrl: 'https://r',
      callbackUrl: 'https://c',
      channel: 'wave',
      payer: {},
    });
    await provider.fetchStatus('TX-1');
    await provider.getBalances();
    await provider.listChannels();
    await client.registerWebhook(
      'https://a.test/api/v1/payments/fineopay-psp/webhook',
    );
    expect(
      calls.map((c) => c.url).some((u) => /transfer|payout/i.test(u)),
    ).toBe(false);
  });

  it('canaux : cache de quelques minutes, repli sur la liste par défaut si l’appel échoue', async () => {
    fakeFetch({ 'GET /channels': { body: CHANNELS_BODY } });
    const a = psp();
    await a.provider.listChannels();
    await a.provider.listChannels();
    expect(calls).toHaveLength(1);
    fakeFetch({}); // 404 : échec
    const b = psp();
    expect(await b.provider.listChannels()).toEqual(DEFAULT_CHANNELS);
  });
});

// ── Frais selon le type de canal ──

describe('frais de service selon le type de canal', () => {
  const country = {
    currencyDecimals: 0,
    seedServiceFeeRate: D(5),
    shopServiceFeeRate: D(7),
    ticketServiceFeeRate: D(10),
    cardSeedServiceFeeRate: D(8),
    cardShopServiceFeeRate: D(9),
    cardTicketServiceFeeRate: D(12),
    providerFeesPaidBy: 'PLATFORM' as const,
    providerFeeRate: D(3),
  };
  const svc = new ServiceFeeService({} as never);
  const org = { seedFeeBearer: 'PAYER' as const };

  it('taux Mobile Money (actuels) ou carte', () => {
    expect(serviceFeeRateFor('SEED', country)).toBe(5);
    expect(serviceFeeRateFor('SEED', country, 'mobile_money')).toBe(5);
    expect(serviceFeeRateFor('SEED', country, 'card')).toBe(8);
    expect(serviceFeeRateFor('PURCHASE', country, 'card')).toBe(9);
    expect(serviceFeeRateFor('TICKET', country, 'card')).toBe(12);
  });

  it('PLATFORM : le fidèle paie prix + FA au taux du canal', () => {
    expect(
      svc.compute('SEED', 10000, org, country, 'mobile_money'),
    ).toMatchObject({ serviceFee: 500, total: 10500 });
    expect(svc.compute('SEED', 10000, org, country, 'card')).toMatchObject({
      serviceFee: 800,
      total: 10800,
    });
  });

  it('ORGANIZATION : le ministère supporte le FA du canal', () => {
    const o = { seedFeeBearer: 'ORGANIZATION' as const };
    expect(svc.compute('SEED', 10000, o, country, 'card')).toMatchObject({
      serviceFee: 800,
      total: 10000,
      net: 9200,
    });
  });

  it('PAYER : aucun frais Eclesify, quel que soit le canal', () => {
    const c = { ...country, providerFeesPaidBy: 'PAYER' as const };
    expect(svc.compute('SEED', 10000, org, c, 'card')).toMatchObject({
      serviceFee: 0,
      total: 10000,
    });
  });

  it('devis PSP : provider, channels et frais du canal choisi ; canal inconnu refusé', async () => {
    fakeFetch({ 'GET /channels': { body: CHANNELS_BODY } });
    const { provider } = psp();
    const reg = new PaymentProviderRegistry(
      new FineoPayLinkProvider({} as never),
      provider,
    );
    const prisma = {
      branch: {
        findUnique: jest.fn().mockResolvedValue({
          organization: {
            kind: 'CHURCH',
            verificationStatus: 'VERIFIED',
            seedFeeBearer: 'PAYER',
            shopFeeBearer: 'PAYER',
            ticketFeeBearer: 'PAYER',
            country: {
              ...country,
              iso2: 'CI',
              isActive: true,
              currencyCode: 'XOF',
              currencySymbol: 'FCFA',
              minAmount: D(100),
              maxAmount: D(1e6),
              paymentProvider: 'FINEOPAY_PSP',
            },
          },
        }),
      },
    };
    const q = new ServiceFeeService(prisma as never, reg);
    const card = await q.quote({
      branchId: 'b',
      amount: 10000,
      channel: 'visa',
    });
    expect(card).toMatchObject({
      provider: 'FINEOPAY_PSP',
      channel: 'visa',
      serviceFee: 800,
      total: 10800,
    });
    expect(card.channels?.map((c) => c.code)).toEqual([
      'orange_money',
      'wave',
      'visa',
    ]);
    const mm = await q.quote({
      branchId: 'b',
      amount: 10000,
      channel: 'wave',
    });
    expect(mm).toMatchObject({ serviceFee: 500, total: 10500 });
    await expect(
      q.quote({
        branchId: 'b',
        amount: 10000,
        channel: 'bank_transfer',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

// ── Création d'une semence avec la PSP ──

function seedFlow(o: { provider?: Code; configured?: boolean } = {}) {
  const country = {
    id: 'c1',
    iso2: 'CI',
    isActive: true,
    currencyCode: 'XOF',
    currencySymbol: 'FCFA',
    currencyDecimals: 0,
    minAmount: D(200),
    maxAmount: D(100000),
    seedServiceFeeRate: D(5),
    shopServiceFeeRate: D(7),
    ticketServiceFeeRate: D(10),
    cardSeedServiceFeeRate: D(8),
    cardShopServiceFeeRate: D(9),
    cardTicketServiceFeeRate: D(12),
    providerFeeRate: D(3),
    providerFeesPaidBy: 'PLATFORM',
    paymentProvider: o.provider ?? Code.FINEOPAY_PSP,
  };
  const org = {
    id: 'o1',
    name: 'Église',
    kind: 'CHURCH',
    verificationStatus: 'VERIFIED',
    seedFeeBearer: 'PAYER',
    shopFeeBearer: 'PAYER',
    ticketFeeBearer: 'PAYER',
    country,
  };
  const created: any[] = [];
  const updates: any[] = [];
  const prisma = {
    teaching: {
      findUnique: jest.fn().mockResolvedValue({
        id: 't1',
        title: 'Message',
        status: 'PUBLISHED',
        hiddenByAdmin: false,
        branchId: 'b1',
        branch: { organization: org },
      }),
    },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ firstName: 'Awa', phone: '+2250700000000' }),
    },
    payment: {
      create: jest.fn().mockImplementation(({ data }: any) => {
        created.push(data);
        return Promise.resolve({
          id: 'p1',
          reference: 'ECL-X',
          payerPhone: '+2250700000000',
          ...data,
        });
      }),
      update: jest.fn().mockImplementation((a: any) => {
        updates.push(a.data);
        return Promise.resolve({});
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1',
        reference: 'ECL-X',
        status: 'PENDING',
        provider: 'FINEOPAY_PSP',
        channel: 'visa',
        amount: D(10000),
        totalAmount: D(10800),
        serviceFeeAmount: D(800),
        serviceFeeRate: D(8),
        netAmount: D(10000),
        feeBearer: 'PAYER',
        currencyCode: 'XOF',
        providerFeesPaidBy: 'PLATFORM',
        country: { currencySymbol: 'FCFA' },
        branch: {
          id: 'b1',
          name: 'B',
          organization: { id: 'o1', name: 'Église', slug: 'e' },
        },
        teaching: { id: 't1', title: 'Message' },
        live: null,
        payer: null,
        validationData: [{ method: 'ussd', data: '*144#' }],
      }),
    },
  };
  const link = {
    isConfigured: () => true,
    createCheckout: jest.fn().mockResolvedValue({
      paymentUrl: 'https://p.test/x',
      providerReference: 'L1',
    }),
  };
  const config = configOf();
  const client = new FineoPayPspClient(
    o.configured === false
      ? configOf({ FINEOPAY_PSP_API_KEY: undefined })
      : config,
  );
  const reg = new PaymentProviderRegistry(
    new FineoPayLinkProvider(link as never, config),
    new FineoPayPspProvider(client, config),
  );
  const audit = { log: jest.fn() };
  const svc = new SeedsService(
    prisma as never,
    link as never,
    audit as never,
    {} as never,
    config,
    new ServiceFeeService(prisma as never, reg),
    reg,
  );
  return { svc, prisma, link, created, updates };
}

describe('semence avec FineoPay PSP', () => {
  const user = { id: 'u1' } as never;

  it('canal carte : frais carte, paiement figé avec provider/channel et identifiants PSP', async () => {
    fakeFetch({
      'GET /channels': { body: CHANNELS_BODY },
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
    });
    const { svc, created, updates, link } = seedFlow();
    const res = await svc.create(user, {
      teachingId: 't1',
      amount: 10000,
      channel: 'visa',
    });
    expect(created[0]).toMatchObject({
      provider: 'FINEOPAY_PSP',
      channel: 'visa',
      serviceFeeRate: 8,
      serviceFeeAmount: 800,
      totalAmount: 10800,
    });
    const sent = JSON.parse(
      calls.find((c) => c.url.endsWith('/payments/initiate'))!.init
        .body as string,
    );
    expect(sent).toMatchObject({
      amount: 10800,
      channel: 'visa',
      country: 'CI',
      merchantReference: created[0].reference,
    });
    expect(updates[0]).toMatchObject({
      status: 'PENDING',
      checkoutUrl: 'https://pay.test/abc',
      providerReference: 'TX-1',
      partnerTransactionId: 'PT-9',
    });
    expect(link.createCheckout).not.toHaveBeenCalled();
    expect(res).toMatchObject({ provider: 'FINEOPAY_PSP', channel: 'visa' });
  });

  it('Mobile Money : taux habituels', async () => {
    fakeFetch({
      'GET /channels': { body: CHANNELS_BODY },
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
    });
    const { svc, created } = seedFlow();
    await svc.create(user, {
      teachingId: 't1',
      amount: 10000,
      channel: 'wave',
    });
    expect(created[0]).toMatchObject({
      serviceFeeRate: 5,
      totalAmount: 10500,
      channel: 'wave',
    });
  });

  it('canal manquant, inactif ou inconnu : refusé, rien n’est créé', async () => {
    fakeFetch({ 'GET /channels': { body: CHANNELS_BODY } });
    const { svc, created } = seedFlow();
    await expect(
      svc.create(user, { teachingId: 't1', amount: 10000 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.create(user, {
        teachingId: 't1',
        amount: 10000,
        channel: 'mastercard',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.create(user, {
        teachingId: 't1',
        amount: 10000,
        channel: 'bank_transfer',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(created).toHaveLength(0);
  });

  it('PSP sans clé : erreur lisible 503, rien n’est créé', async () => {
    const { svc, created } = seedFlow({ configured: false });
    const err = await svc
      .create(user, { teachingId: 't1', amount: 10000, channel: 'wave' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(503);
    expect(created).toHaveLength(0);
  });

  it('erreur PSP (canal indisponible) : message lisible, paiement en échec', async () => {
    fakeFetch({
      'GET /channels': { body: CHANNELS_BODY },
      'POST /payments/initiate': {
        status: 400,
        body: { error: { code: 'CHANNEL_UNAVAILABLE' } },
      },
    });
    const { svc, prisma } = seedFlow();
    const err = await svc
      .create(user, { teachingId: 't1', amount: 10000, channel: 'wave' })
      .catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(400);
    expect(String((err as HttpException).message)).toContain(
      'moyen de paiement',
    );
    expect(prisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          failureReason: 'checkout_creation_failed',
        }),
      }),
    );
  });

  it('pays en FINEOPAY_LINK : le canal est ignoré, rien ne change', async () => {
    fakeFetch({});
    const { svc, created, link } = seedFlow({ provider: Code.FINEOPAY_LINK });
    await svc.create(user, {
      teachingId: 't1',
      amount: 10000,
      channel: 'visa',
    });
    expect(link.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10500 }),
    );
    expect(created[0]).toMatchObject({
      provider: 'FINEOPAY_LINK',
      channel: null,
      serviceFeeRate: 5,
    });
    expect(calls).toHaveLength(0);
  });
});

// ── Webhook PSP ──

function webhookFlow(
  o: {
    paymentProvider?: Code;
    status?: object | 'down';
    paymentStatus?: string;
    type?: string;
  } = {},
) {
  const payment = {
    id: 'p1',
    reference: 'ECL-X',
    type: o.type ?? 'SEED',
    status: o.paymentStatus ?? 'PENDING',
    provider: o.paymentProvider ?? Code.FINEOPAY_PSP,
    providerReference: 'TX-1',
    amount: D(10000),
    totalAmount: D(10500),
    currencyCode: 'XOF',
  };
  const seen = new Set<string>();
  const prisma = {
    payment: {
      findUnique: jest
        .fn()
        .mockImplementation(({ where }: any) =>
          Promise.resolve(
            where.reference === 'ECL-X' || where.providerReference === 'TX-1'
              ? payment
              : null,
          ),
        ),
    },
    paymentWebhookEvent: {
      create: jest.fn().mockImplementation(({ data }: any) => {
        const k = `${data.provider}|${data.eventId}`;
        if (seen.has(k)) {
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'x',
            }),
          );
        }
        seen.add(k);
        return Promise.resolve({ id: 'e1' });
      }),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'e1', processedAt: new Date() }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const callback = new PaymentCallbackService(
    prisma as never,
    {} as never,
    audit as never,
    {} as never,
  );
  const succeed = jest
    .fn()
    .mockResolvedValue({ changed: true, status: 'SUCCEEDED' });
  const fail = jest.fn().mockResolvedValue({ changed: true, status: 'FAILED' });
  (callback as any).succeed = succeed;
  (callback as any).fail = fail;
  (callback as any).sendReceipt = jest.fn();
  const provider = new FineoPayPspProvider(
    new FineoPayPspClient(configOf()),
    configOf(),
  );
  jest.spyOn(provider, 'fetchStatus').mockImplementation(() =>
    o.status === 'down'
      ? Promise.reject(new Error('down'))
      : Promise.resolve(
          parsePspNotification(
            o.status ?? {
              transactionId: 'TX-1',
              merchantReference: 'ECL-X',
              status: 'completed',
              amount: 10500,
              currency: 'XOF',
            },
          ),
        ),
  );
  const svc = new PspWebhookService(
    prisma as never,
    provider,
    callback,
    audit as never,
  );
  return { svc, prisma, audit, succeed, fail, provider };
}

const payload = (over: object = {}) => ({
  event: 'payment.completed',
  transactionId: 'TX-1',
  merchantReference: 'ECL-X',
  status: 'completed',
  amount: 10500,
  currency: 'XOF',
  customerPhone: '+2250700000000',
  timestamp: 't',
  ...over,
});
const signed = (p: object) => ({
  headers: {},
  query: {},
  body: {
    ...p,
    signature: `sha256=${hmacSha256Hex(SECRET, JSON.stringify(p))}`,
  },
});

describe('webhook FineoPay PSP', () => {
  it('signature valide : état revérifié chez FineoPay puis succeed()', async () => {
    const { svc, succeed, provider } = webhookFlow();
    const res = await svc.handle(signed(payload()));
    expect(res).toMatchObject({ received: true, status: 'SUCCEEDED' });
    expect(provider.fetchStatus).toHaveBeenCalledWith('TX-1');
    expect(succeed).toHaveBeenCalledTimes(1);
  });

  it('signature invalide ou absente : 401, aucune lecture, aucun paiement touché', async () => {
    const { svc, succeed, prisma, provider } = webhookFlow();
    await expect(
      svc.handle({
        headers: {},
        query: {},
        body: { ...payload(), signature: 'sha256=00' },
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      svc.handle({ headers: {}, query: {}, body: payload() }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(succeed).not.toHaveBeenCalled();
    expect(prisma.payment.findUnique).not.toHaveBeenCalled();
    expect(provider.fetchStatus).not.toHaveBeenCalled();
  });

  it('secret non configuré : 503', async () => {
    const w = webhookFlow();
    jest.spyOn(w.provider, 'isWebhookConfigured').mockReturnValue(false);
    await expect(w.svc.handle(signed(payload()))).rejects.toMatchObject({
      status: 503,
    });
  });

  it('rejouée : traitée une seule fois', async () => {
    const { svc, succeed, prisma } = webhookFlow();
    const req = signed(payload());
    await svc.handle(req);
    const again = await svc.handle(req);
    expect(again).toMatchObject({ duplicate: true });
    expect(succeed).toHaveBeenCalledTimes(1);
    expect(prisma.paymentWebhookEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ provider: 'FINEOPAY_PSP' }),
      }),
    );
  });

  it('montant différent dans le webhook : refusé', async () => {
    const { svc, succeed, audit } = webhookFlow();
    await expect(
      svc.handle(signed(payload({ amount: 100 }))),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(succeed).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'payment.callback.mismatch' }),
    );
  });

  it('la revérification ne confirme pas (montant, statut, référence) : rien n’est terminé', async () => {
    for (const status of [
      {
        transactionId: 'TX-1',
        merchantReference: 'ECL-X',
        status: 'completed',
        amount: 9999,
        currency: 'XOF',
      },
      {
        transactionId: 'TX-1',
        merchantReference: 'ECL-X',
        status: 'pending',
        amount: 10500,
        currency: 'XOF',
      },
      {
        transactionId: 'TX-1',
        merchantReference: 'AUTRE',
        status: 'completed',
        amount: 10500,
        currency: 'XOF',
      },
      {
        transactionId: 'TX-1',
        merchantReference: 'ECL-X',
        status: 'completed',
        currency: 'XOF',
      },
      {
        transactionId: 'TX-1',
        merchantReference: 'ECL-X',
        status: 'completed',
        amount: 10500,
        currency: 'EUR',
      },
    ]) {
      const { svc, succeed } = webhookFlow({ status });
      const res = await svc.handle(signed(payload()));
      expect(res).toMatchObject({ ignored: true });
      expect(succeed).not.toHaveBeenCalled();
    }
  });

  it('FineoPay injoignable à la revérification : 503 (il renverra le webhook)', async () => {
    const { svc, succeed } = webhookFlow({ status: 'down' });
    await expect(svc.handle(signed(payload()))).rejects.toMatchObject({
      status: 503,
    });
    expect(succeed).not.toHaveBeenCalled();
  });

  it('échec et annulation : fail() après revérification', async () => {
    for (const [event, status] of [
      ['payment.failed', 'failed'],
      ['payment.cancelled', 'cancelled'],
    ]) {
      const { svc, fail, succeed } = webhookFlow({
        status: {
          transactionId: 'TX-1',
          merchantReference: 'ECL-X',
          status,
          amount: 10500,
          currency: 'XOF',
        },
      });
      const res = await svc.handle(signed(payload({ event, status })));
      expect(res).toMatchObject({ status: 'FAILED' });
      expect(fail).toHaveBeenCalledTimes(1);
      expect(succeed).not.toHaveBeenCalled();
    }
  });

  it('un « échec » démenti par FineoPay (encore payé) n’annule rien', async () => {
    const { svc, fail } = webhookFlow(); // statut chez FineoPay : completed
    const res = await svc.handle(
      signed(payload({ event: 'payment.failed', status: 'failed' })),
    );
    expect(res).toMatchObject({ ignored: true });
    expect(fail).not.toHaveBeenCalled();
  });

  it('initiated : ignoré ; transaction d’un autre agrégateur : introuvable', async () => {
    const a = webhookFlow();
    expect(
      await a.svc.handle(
        signed(payload({ event: 'payment.initiated', status: 'initiated' })),
      ),
    ).toMatchObject({ ignored: true });
    const b = webhookFlow({ paymentProvider: Code.FINEOPAY_LINK });
    await expect(b.svc.handle(signed(payload()))).rejects.toMatchObject({
      status: 404,
    });
    expect(b.succeed).not.toHaveBeenCalled();
  });

  it('transaction différente de celle enregistrée : non confirmée', async () => {
    const { svc, succeed } = webhookFlow();
    const res = await svc.handle(
      signed(payload({ transactionId: 'TX-OTHER' })),
    );
    expect(res).toMatchObject({ ignored: true });
    expect(succeed).not.toHaveBeenCalled();
  });
});

describe('échec PSP d’un paiement boutique : stock libéré', () => {
  it('fail() annule la commande et rend le stock (une seule fois)', async () => {
    const tx = {
      payment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ status: 'FAILED', type: 'PURCHASE' }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          branchId: 'b1',
          items: [{ variantId: 'v1', quantity: 2 }],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      productStock: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = { $transaction: (fn: (t: unknown) => unknown) => fn(tx) };
    const svc = new PaymentCallbackService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const out = await svc.fail(
      'p1',
      parsePspNotification({ event: 'payment.failed', status: 'failed' }),
    );
    expect(out).toMatchObject({ changed: true });
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'CANCELLED',
          cancelReason: 'payment_failed',
        }),
      }),
    );
    expect(tx.productStock.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { quantity: { increment: 2 }, reserved: { decrement: 2 } },
      }),
    );
  });
});

describe('bascule de pays pendant un paiement en cours', () => {
  it('un paiement PSP se termine avec la PSP même si le pays est repassé en LINK', async () => {
    // Le webhook ne regarde que payment.provider, jamais le pays
    const { svc, succeed } = webhookFlow({
      paymentProvider: Code.FINEOPAY_PSP,
    });
    await svc.handle(signed(payload()));
    expect(succeed).toHaveBeenCalled();
  });

  it('un paiement LINK en cours n’est pas terminé par la PSP (pays passé en PSP)', async () => {
    const { svc, succeed } = webhookFlow({
      paymentProvider: Code.FINEOPAY_LINK,
    });
    await expect(svc.handle(signed(payload()))).rejects.toMatchObject({
      status: 404,
    });
    expect(succeed).not.toHaveBeenCalled();
  });

  it('la création suit l’agrégateur du pays au moment de la commande', async () => {
    fakeFetch({
      'GET /channels': { body: CHANNELS_BODY },
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
    });
    const a = seedFlow({ provider: Code.FINEOPAY_LINK });
    await a.svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
    });
    expect(a.created[0].provider).toBe('FINEOPAY_LINK');
    const b = seedFlow({ provider: Code.FINEOPAY_PSP });
    await b.svc.create({ id: 'u1' } as never, {
      teachingId: 't1',
      amount: 10000,
      channel: 'wave',
    });
    expect(b.created[0].provider).toBe('FINEOPAY_PSP');
  });
});

// ── Boutique ──

describe('commande boutique avec la PSP', () => {
  it('canal requis ; paiement figé avec provider/channel ; frais carte', async () => {
    fakeFetch({
      'GET /channels': { body: CHANNELS_BODY },
      'POST /payments/initiate': { status: 201, body: INITIATE_BODY },
    });
    const country = {
      id: 'c1',
      iso2: 'CI',
      isActive: true,
      currencyCode: 'XOF',
      currencySymbol: 'FCFA',
      currencyDecimals: 0,
      seedServiceFeeRate: D(5),
      shopServiceFeeRate: D(7),
      ticketServiceFeeRate: D(10),
      cardSeedServiceFeeRate: D(8),
      cardShopServiceFeeRate: D(9),
      cardTicketServiceFeeRate: D(12),
      providerFeesPaidBy: 'PLATFORM',
      providerFeeRate: D(3),
      paymentProvider: 'FINEOPAY_PSP',
    };
    const variant = {
      id: 'v1',
      name: 'V',
      price: D(5000),
      isActive: true,
      product: {
        id: 'pr1',
        title: 'Livre',
        images: [],
        status: 'PUBLISHED',
        hiddenAt: null,
        maxPerOrder: 3,
        organization: {
          id: 'o1',
          name: 'É',
          kind: 'CHURCH',
          verificationStatus: 'VERIFIED',
          seedFeeBearer: 'PAYER',
          shopFeeBearer: 'PAYER',
          ticketFeeBearer: 'PAYER',
          country,
        },
      },
    };
    let paymentData: any;
    const tx = {
      productVariant: { findUnique: jest.fn().mockResolvedValue(variant) },
      branch: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b1', name: 'B' }),
      },
      productStock: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 's1', quantity: 10, reserved: 0 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      payment: {
        create: jest.fn().mockImplementation(({ data }: any) => {
          paymentData = data;
          return Promise.resolve({ id: 'p1', reference: 'ECL-X', ...data });
        }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn(),
      },
      order: {
        create: jest.fn().mockResolvedValue({ id: 'o-1', number: 'CMD-1' }),
        findUnique: jest.fn(),
        updateMany: jest.fn(),
      },
      auditLog: { create: jest.fn() },
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
      user: { findUnique: jest.fn().mockResolvedValue({ firstName: 'Awa' }) },
      order: { ...tx.order, findFirst: jest.fn().mockResolvedValue(null) },
    };
    const config = configOf();
    const reg = new PaymentProviderRegistry(
      new FineoPayLinkProvider({ isConfigured: () => true } as never, config),
      new FineoPayPspProvider(new FineoPayPspClient(config), config),
    );
    const svc = new ShopOrdersService(
      prisma as never,
      {} as never,
      { log: jest.fn() } as never,
      new ServiceFeeService(prisma as never, reg),
      config,
      { signedUrl: () => Promise.resolve('u') } as never,
      reg,
    );
    await expect(
      svc.create({ id: 'u1' } as never, {
        variantId: 'v1',
        branchId: 'b1',
        quantity: 2,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await svc
      .create({ id: 'u1' } as never, {
        variantId: 'v1',
        branchId: 'b1',
        quantity: 2,
        channel: 'visa',
      })
      .catch(() => undefined);
    expect(paymentData).toMatchObject({
      provider: 'FINEOPAY_PSP',
      channel: 'visa',
      serviceFeeRate: 9,
      totalAmount: 10900,
    });
    const sent = JSON.parse(
      calls.find((c) => c.url.endsWith('/payments/initiate'))!.init
        .body as string,
    );
    expect(sent).toMatchObject({ amount: 10900, channel: 'visa' });
  });
});

// ── Bascule de pays refusée sans clé ──

describe('activation de FineoPay PSP dans un pays', () => {
  function countries(configured: boolean) {
    const prisma = {
      country: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'c1',
          paymentProvider: 'FINEOPAY_LINK',
          timezone: 'Africa/Abidjan',
          minAmount: D(1),
          maxAmount: D(10),
          suggestedAmounts: [],
        }),
        update: jest.fn().mockResolvedValue({ id: 'c1' }),
      },
    };
    const client = new FineoPayPspClient(
      configOf(configured ? {} : { FINEOPAY_PSP_API_KEY: undefined }),
    );
    const admin = new PspAdminService(prisma as never, client, configOf(), {
      log: jest.fn(),
    } as never);
    return {
      svc: new CountriesService(
        prisma as never,
        { log: jest.fn() } as never,
        admin,
      ),
      prisma,
    };
  }

  it('refusée sans clé, avec un message clair', async () => {
    const { svc, prisma } = countries(false);
    await expect(
      svc.update('c1', { paymentProvider: Code.FINEOPAY_PSP }, 'a'),
    ).rejects.toThrow(/PSP/);
    expect(prisma.country.update).not.toHaveBeenCalled();
  });

  it('acceptée avec la clé ; le retour vers LINK est toujours permis', async () => {
    const ok = countries(true);
    await ok.svc.update('c1', { paymentProvider: Code.FINEOPAY_PSP }, 'a');
    expect(ok.prisma.country.update).toHaveBeenCalled();
    const back = countries(false);
    await back.svc.update('c1', { paymentProvider: Code.FINEOPAY_LINK }, 'a');
    expect(back.prisma.country.update).toHaveBeenCalled();
  });
});

describe('solde PSP (lecture seule)', () => {
  it('solde FineoPay à côté de notre total, écart ; jamais d’erreur si l’appel échoue', async () => {
    fakeFetch({
      'GET /balances': {
        body: {
          data: [
            {
              currency: 'XOF',
              available: 12000,
              ledger: 12000,
              accountId: 'a',
              updatedAt: 'z',
            },
          ],
        },
      },
    });
    const prisma = {
      country: { count: jest.fn().mockResolvedValue(1) },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { currency: 'XOF', ledger: 10000, reserved: 1000 },
        ]),
    };
    const admin = new PspAdminService(
      prisma as never,
      new FineoPayPspClient(configOf()),
      configOf(),
      {} as never,
    );
    const r = await admin.balance();
    expect(r.items[0]).toMatchObject({
      currency: 'XOF',
      gap: 1000,
      ours: { total: 11000 },
      provider: { available: 12000 },
    });
    fakeFetch({});
    const failed = await admin.balance();
    expect(failed).toMatchObject({
      enabled: true,
      error: 'unavailable',
      items: [],
    });
    prisma.country.count.mockResolvedValue(0);
    expect(await admin.balance()).toMatchObject({ enabled: false });
  });
});

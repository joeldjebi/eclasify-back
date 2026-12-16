import {
  authHeaders,
  buildCheckoutBody,
  normalizeStatus,
  parseCheckoutResponse,
  parseNotification,
  sanitizeNotification,
} from './fineopay.adapter';
import { isValidCallbackToken, presentedToken } from './callback-token';
import {
  newReceiptNumber,
  newReference,
  seedPeriodWhere,
  splitCommission,
} from './seed-rules';

describe('adaptateur FineoPay', () => {
  it('lit l’URL de paiement sous plusieurs formes et refuse http', () => {
    expect(
      parseCheckoutResponse({
        data: { checkoutLink: 'https://p.test/x', id: 'T1' },
      }),
    ).toEqual({ paymentUrl: 'https://p.test/x', providerReference: 'T1' });
    expect(
      parseCheckoutResponse({ paymentUrl: 'https://p.test/y' })?.paymentUrl,
    ).toBe('https://p.test/y');
    expect(parseCheckoutResponse({ url: 'http://p.test/z' })).toBeNull();
    expect(parseCheckoutResponse({})).toBeNull();
  });

  it('normalise les statuts', () => {
    expect(normalizeStatus('success')).toBe('SUCCEEDED');
    expect(normalizeStatus('PAID')).toBe('SUCCEEDED');
    expect(normalizeStatus('cancelled')).toBe('FAILED');
    expect(normalizeStatus('Pending')).toBe('PENDING');
    expect(normalizeStatus('???')).toBe('UNKNOWN');
    expect(normalizeStatus(undefined)).toBe('UNKNOWN');
  });

  it('lit une notification et n’en garde aucune donnée de carte', () => {
    const n = parseNotification({
      data: {
        reference: 'ECL-1',
        status: 'SUCCESS',
        amount: '1000',
        card: { number: '4242' },
      },
    });
    expect(n).toMatchObject({
      reference: 'ECL-1',
      status: 'SUCCEEDED',
      amount: 1000,
    });
    expect(JSON.stringify(sanitizeNotification(n))).not.toContain('4242');
  });

  it('construit la requête sans champs vides', () => {
    const body = buildCheckoutBody({
      businessCode: 'b',
      amount: 500,
      currency: 'XOF',
      reference: 'R',
      description: 'd',
      returnUrl: 'https://r',
      callbackUrl: 'https://c',
      payer: {},
    });
    expect(body).not.toHaveProperty('customer');
    expect(authHeaders('k', 'b')['x-api-key']).toBe('k');
  });
});

describe('jeton de callback', () => {
  it('compare à temps constant et accepte en-têtes ou paramètre', () => {
    expect(
      isValidCallbackToken('secret-secret-secret', 'secret-secret-secret'),
    ).toBe(true);
    expect(
      isValidCallbackToken('secret-secret-secret', 'secret-secret-secreT'),
    ).toBe(false);
    expect(isValidCallbackToken('secret-secret-secret', 'x')).toBe(false);
    expect(isValidCallbackToken(undefined, 'x')).toBe(false);
    expect(isValidCallbackToken('abc', undefined)).toBe(false);
    expect(presentedToken({ 'x-callback-token': 'a' }, {})).toBe('a');
    expect(presentedToken({ authorization: 'Bearer b' }, {})).toBe('b');
    expect(presentedToken({}, { token: 'c' })).toBe('c');
    expect(presentedToken({}, {})).toBeUndefined();
  });
});

describe('règles des semences', () => {
  it('calcule la commission', () => {
    expect(splitCommission(1000, 2.5, 0)).toEqual({ commission: 25, net: 975 });
    expect(splitCommission(1000, null, 0)).toEqual({
      commission: 0,
      net: 1000,
    });
    expect(splitCommission(333, 3, 0)).toEqual({ commission: 10, net: 323 });
  });

  it('génère des références uniques', () => {
    expect(newReference()).toMatch(/^ECL-[A-Z2-9]{8}-[A-Z2-9]{8}$/);
    expect(newReference()).not.toBe(newReference());
    expect(newReceiptNumber(new Date('2026-12-21T10:00:00Z'))).toMatch(
      /^REC-202612-[A-Z2-9]{8}$/,
    );
  });
});

describe('période de « Mes semences »', () => {
  it('sans borne : aucun filtre', () => {
    expect(seedPeriodWhere()).toEqual({});
  });

  it('borne le mois (début inclus, fin exclue) sur la date de paiement ou de création', () => {
    const w = seedPeriodWhere(
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    );
    const range = {
      gte: new Date('2026-12-01T00:00:00.000Z'),
      lt: new Date('2027-01-01T00:00:00.000Z'),
    };
    expect(w).toEqual({
      OR: [{ paidAt: range }, { paidAt: null, createdAt: range }],
    });
  });

  it('accepte une seule borne', () => {
    const w = seedPeriodWhere(undefined, '2027-01-01T00:00:00.000Z');
    expect(w).toEqual({
      OR: [
        { paidAt: { lt: new Date('2027-01-01T00:00:00.000Z') } },
        {
          paidAt: null,
          createdAt: { lt: new Date('2027-01-01T00:00:00.000Z') },
        },
      ],
    });
  });
});

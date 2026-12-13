import { FetchFn, SmsSendError } from '../sms.types';
import { HttpSmsSender } from './http.sms';
import { LogSmsSender } from './log.sms';
import { OrangeSmsSender } from './orange.sms';
import { TwilioSmsSender } from './twilio.sms';
import { Logger } from '@nestjs/common';

type Call = { url: string; init: RequestInit };

/** Double de fetch : renvoie les réponses prévues dans l'ordre et garde les appels. */
function fakeFetch(...responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = jest.fn((url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url:
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      init: init ?? {},
    });
    const next = responses.shift();
    if (!next) throw new Error('appel inattendu');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { fetch: fn as unknown as FetchFn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const headers = (c: Call) => c.init.headers as Record<string, string>;

describe('OrangeSmsSender', () => {
  const base = {
    clientId: 'id',
    clientSecret: 'secret',
    sender: 'tel:+2250000',
    timeoutMs: 5000,
  };

  it('obtient un jeton puis envoie le SMS au format Orange', async () => {
    const { fetch, calls } = fakeFetch(
      json(200, {
        token_type: 'Bearer',
        access_token: 'tok1',
        expires_in: '3600',
      }),
      json(201, { outboundSMSMessageRequest: {} }),
    );
    const sender = new OrangeSmsSender({
      ...base,
      senderName: 'Eclesify',
      fetch,
    });
    await sender.send('+2250700000000', 'Bonjour');

    expect(calls[0].url).toBe('https://api.orange.com/oauth/v3/token');
    expect(calls[0].init.method).toBe('POST');
    expect(headers(calls[0]).Authorization).toBe(
      `Basic ${Buffer.from('id:secret').toString('base64')}`,
    );
    expect(headers(calls[0])['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(calls[0].init.body).toBe('grant_type=client_credentials');

    expect(calls[1].url).toBe(
      'https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B2250000/requests',
    );
    expect(headers(calls[1]).Authorization).toBe('Bearer tok1');
    expect(JSON.parse(calls[1].init.body as string)).toEqual({
      outboundSMSMessageRequest: {
        address: 'tel:+2250700000000',
        senderAddress: 'tel:+2250000',
        senderName: 'Eclesify',
        outboundSMSTextMessage: { message: 'Bonjour' },
      },
    });
    expect(calls[1].init.signal).toBeDefined();
  });

  it('garde le jeton en cache jusqu’à son expiration', async () => {
    let now = 1_000_000;
    const { fetch, calls } = fakeFetch(
      json(200, { access_token: 'tok1', expires_in: '3600' }),
      json(201, {}),
      json(201, {}),
      json(200, { access_token: 'tok2', expires_in: 3600 }),
      json(201, {}),
    );
    const sender = new OrangeSmsSender({ ...base, fetch, now: () => now });
    await sender.send('+2250700000000', 'a');
    await sender.send('+2250700000000', 'b');
    expect(calls.filter((c) => c.url.includes('oauth'))).toHaveLength(1);
    expect(headers(calls[2]).Authorization).toBe('Bearer tok1');
    // 1 h plus tard : nouveau jeton
    now += 3_600_000;
    await sender.send('+2250700000000', 'c');
    expect(calls[3].url).toContain('oauth');
    expect(headers(calls[4]).Authorization).toBe('Bearer tok2');
    expect(sender.name).toBe('orange');
  });

  it('omet senderName s’il n’est pas configuré', async () => {
    const { fetch, calls } = fakeFetch(
      json(200, { access_token: 't', expires_in: '3600' }),
      json(201, {}),
    );
    await new OrangeSmsSender({ ...base, fetch }).send('+2250700000000', 'x');
    const body = JSON.parse(calls[1].init.body as string) as {
      outboundSMSMessageRequest: Record<string, unknown>;
    };
    expect(body.outboundSMSMessageRequest).not.toHaveProperty('senderName');
  });

  it('redemande un jeton une fois si Orange répond 401 (jeton expiré)', async () => {
    const { fetch, calls } = fakeFetch(
      json(200, { access_token: 'old', expires_in: '3600' }),
      json(401, { code: 42, message: 'Expired credentials' }),
      json(200, { access_token: 'new', expires_in: '3600' }),
      json(201, {}),
    );
    await new OrangeSmsSender({ ...base, fetch }).send('+2250700000000', 'x');
    expect(headers(calls[3]).Authorization).toBe('Bearer new');
  });

  it('jeton refusé (identifiants faux) : erreur non réessayable', async () => {
    const { fetch } = fakeFetch(json(401, { error: 'invalid_client' }));
    const error = await new OrangeSmsSender({ ...base, fetch })
      .send('+2250700000000', 'x')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmsSendError);
    expect((error as SmsSendError).retryable).toBe(false);
    expect((error as SmsSendError).status).toBe(401);
  });

  it('erreur 503 ou réseau : réessayable', async () => {
    const a = fakeFetch(
      json(200, { access_token: 't', expires_in: '3600' }),
      json(503, {}),
    );
    const e1 = (await new OrangeSmsSender({ ...base, fetch: a.fetch })
      .send('+2250700000000', 'x')
      .catch((e: unknown) => e)) as SmsSendError;
    expect(e1.retryable).toBe(true);

    const timeout = new Error('timeout');
    timeout.name = 'TimeoutError';
    const b = fakeFetch(timeout);
    const e2 = (await new OrangeSmsSender({ ...base, fetch: b.fetch })
      .send('+2250700000000', 'x')
      .catch((e: unknown) => e)) as SmsSendError;
    expect(e2.retryable).toBe(true);
    expect(e2.message).toContain('délai dépassé');
  });

  it('400 (numéro refusé) : non réessayable', async () => {
    const { fetch } = fakeFetch(
      json(200, { access_token: 't', expires_in: '3600' }),
      json(400, { requestError: {} }),
    );
    const e = (await new OrangeSmsSender({ ...base, fetch })
      .send('+2250700000000', 'x')
      .catch((err: unknown) => err)) as SmsSendError;
    expect(e.retryable).toBe(false);
  });
});

describe('TwilioSmsSender', () => {
  const sid = `AC${'a'.repeat(32)}`;

  it('envoie un formulaire avec From', async () => {
    const { fetch, calls } = fakeFetch(
      json(201, { sid: 'SM1', status: 'queued' }),
    );
    await new TwilioSmsSender({
      accountSid: sid,
      authToken: 'tok',
      from: '+15550001111',
      timeoutMs: 5000,
      fetch,
    }).send('+2250700000000', 'Code 1234');
    expect(calls[0].url).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
    );
    expect(headers(calls[0]).Authorization).toBe(
      `Basic ${Buffer.from(`${sid}:tok`).toString('base64')}`,
    );
    expect(headers(calls[0])['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    const form = new URLSearchParams(calls[0].init.body as string);
    expect(form.get('To')).toBe('+2250700000000');
    expect(form.get('Body')).toBe('Code 1234');
    expect(form.get('From')).toBe('+15550001111');
    expect(form.has('MessagingServiceSid')).toBe(false);
  });

  it('préfère MessagingServiceSid', async () => {
    const { fetch, calls } = fakeFetch(json(201, {}));
    const mg = `MG${'b'.repeat(32)}`;
    await new TwilioSmsSender({
      accountSid: sid,
      authToken: 'tok',
      from: '+1555',
      messagingServiceSid: mg,
      timeoutMs: 5000,
      fetch,
    }).send('+2250700000000', 'x');
    const form = new URLSearchParams(calls[0].init.body as string);
    expect(form.get('MessagingServiceSid')).toBe(mg);
    expect(form.has('From')).toBe(false);
  });

  it('erreurs : 400 non réessayable, 429 réessayable', async () => {
    const make = (res: Response) =>
      new TwilioSmsSender({
        accountSid: sid,
        authToken: 'tok',
        from: '+1555',
        timeoutMs: 5000,
        fetch: fakeFetch(res).fetch,
      });
    const e400 = (await make(json(400, { code: 21211, message: 'Invalid To' }))
      .send('+225', 'x')
      .catch((e: unknown) => e)) as SmsSendError;
    expect(e400.retryable).toBe(false);
    expect(e400.message).toContain('21211');
    const e429 = (await make(json(429, {}))
      .send('+225', 'x')
      .catch((e: unknown) => e)) as SmsSendError;
    expect(e429.retryable).toBe(true);
  });

  it('exige un expéditeur', () => {
    expect(
      () =>
        new TwilioSmsSender({ accountSid: sid, authToken: 't', timeoutMs: 1 }),
    ).toThrow(/TWILIO_FROM/);
  });
});

describe('HttpSmsSender', () => {
  it('poste { to, message } avec le jeton', async () => {
    const { fetch, calls } = fakeFetch(new Response(null, { status: 204 }));
    await new HttpSmsSender({
      url: 'https://sms.example.com/send',
      token: 'secret',
      timeoutMs: 5000,
      fetch,
    }).send('+2250700000000', 'Bonjour');
    expect(calls[0].url).toBe('https://sms.example.com/send');
    expect(headers(calls[0]).Authorization).toBe('Bearer secret');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      to: '+2250700000000',
      message: 'Bonjour',
    });
  });

  it('sans jeton : pas d’en-tête Authorization ; 500 réessayable', async () => {
    const { fetch, calls } = fakeFetch(json(500, {}));
    const e = (await new HttpSmsSender({
      url: 'https://x.test',
      timeoutMs: 5000,
      fetch,
    })
      .send('+225', 'x')
      .catch((err: unknown) => err)) as SmsSendError;
    expect(headers(calls[0])).not.toHaveProperty('Authorization');
    expect(e.retryable).toBe(true);
  });
});

describe('LogSmsSender', () => {
  it('masque le numéro et le code hors développement', async () => {
    const spy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    await new LogSmsSender(false).send(
      '+2250700000044',
      'votre code est 123456.',
    );
    const line = String(spy.mock.calls[0][0]);
    expect(line).not.toContain('123456');
    expect(line).not.toContain('+2250700000044');
    expect(line).toContain('44');
    spy.mockClear();
    await new LogSmsSender(true).send(
      '+2250700000044',
      'votre code est 123456.',
    );
    expect(String(spy.mock.calls[0][0])).toContain('123456');
    spy.mockRestore();
  });
});

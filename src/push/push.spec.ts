import { generateKeyPairSync } from 'node:crypto';
import { FcmPushSender } from './fcm.sender';
import {
  PUSH_IMAGE_PATTERN,
  PUSH_ROUTE_PATTERN,
  personalize,
} from './push-text';

describe('personalize', () => {
  it('remplace le prénom et le nom', () => {
    expect(
      personalize('Bonjour {prenom} {nom} !', {
        firstName: 'Awa',
        lastName: 'Koné',
      }),
    ).toBe('Bonjour Awa Koné !');
  });
  it('retire proprement un mot sans valeur', () => {
    expect(personalize('Bonjour {prenom}, bienvenue', {})).toBe(
      'Bonjour, bienvenue',
    );
  });
});

describe('liens et images', () => {
  it('accepte les routes internes et refuse le reste', () => {
    expect(PUSH_ROUTE_PATTERN.test('eclesify://app/t/abc-123')).toBe(true);
    expect(PUSH_ROUTE_PATTERN.test('eclesify://app/prayer-wall')).toBe(true);
    expect(PUSH_ROUTE_PATTERN.test('https://evil.example')).toBe(false);
    expect(PUSH_ROUTE_PATTERN.test('eclesify://app/<script>')).toBe(false);
    expect(PUSH_IMAGE_PATTERN.test('http://x.com/a.png')).toBe(false);
  });
});

describe('FcmPushSender (fetch simulé, aucun appel réel)', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const json = Buffer.from(
    JSON.stringify({ client_email: 'sa@test.iam', private_key: privateKey }),
  ).toString('base64');
  const message = {
    token: 'tok'.repeat(10),
    title: 'T',
    body: 'B',
    data: { type: 'campaign' },
  };
  const build = (fcm: (body: unknown) => Response) => {
    const calls: string[] = [];
    const fetchFn = jest.fn((input: string) => {
      calls.push(input);
      if (input.includes('oauth2')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ access_token: 'at', expires_in: 3600 }),
          ),
        );
      }
      return Promise.resolve(fcm(null));
    }) as unknown as typeof fetch;
    return {
      calls,
      sender: new FcmPushSender({
        projectId: 'proj-test',
        serviceAccountJson: json,
        timeoutMs: 1000,
        fetchFn,
      }),
    };
  };

  it('est indisponible sans identifiants', () => {
    expect(new FcmPushSender({ timeoutMs: 1000 }).available).toBe(false);
  });

  it('envoie et met le jeton OAuth en cache', async () => {
    const { sender, calls } = build(() => new Response('{}'));
    expect(await sender.send(message)).toEqual({ ok: true });
    await sender.send(message);
    expect(calls.filter((c) => c.includes('oauth2'))).toHaveLength(1);
  });

  it('signale un jeton UNREGISTERED comme à purger', async () => {
    const { sender } = build(
      () =>
        new Response(JSON.stringify({ error: { status: 'UNREGISTERED' } }), {
          status: 404,
        }),
    );
    expect(await sender.send(message)).toMatchObject({
      ok: false,
      invalidToken: true,
    });
  });

  it('ne purge pas pour un INVALID_ARGUMENT sans rapport avec le jeton', async () => {
    const { sender } = build(
      () =>
        new Response(
          JSON.stringify({
            error: { status: 'INVALID_ARGUMENT', message: 'Invalid image url' },
          }),
          { status: 400 },
        ),
    );
    expect(await sender.send(message)).toMatchObject({
      ok: false,
      invalidToken: false,
      retryable: false,
    });
  });

  it('juge une erreur 503 passagère', async () => {
    const { sender } = build(() => new Response('{}', { status: 503 }));
    expect(await sender.send(message)).toMatchObject({
      ok: false,
      retryable: true,
    });
  });
});

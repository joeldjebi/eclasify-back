import { Logger } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { validateEnv } from '../../config/env.validation';
import { SmsSendError } from '../sms.types';
import { MtargetSmsSender, MtargetSmsOptions } from './mtarget.sms';

interface Seen {
  method?: string;
  contentType?: string;
  form: URLSearchParams;
}

const PASSWORD = 'S3cret-Pass-9876';
const CODE = '482913';

describe('MtargetSmsSender', () => {
  let server: http.Server;
  let seen: Seen[];
  let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  let logs: string[];
  let url: string;

  const ok = (res: http.ServerResponse) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        results: [
          { code: '0', msisdn: '+2250700000044', ticket: 'abc', smscount: '1' },
        ],
      }),
    );
  };

  const make = (extra: Partial<MtargetSmsOptions> = {}) =>
    new MtargetSmsSender({
      url,
      username: 'bwantech',
      password: PASSWORD,
      sender: 'TOOAUTO',
      timeoutSec: 5,
      verifySsl: true,
      retryDelaysMs: [1, 1],
      ...extra,
    });

  beforeEach(async () => {
    seen = [];
    logs = [];
    handler = (_req, res) => ok(res);
    for (const level of ['warn', 'error', 'log'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((m: unknown) => void logs.push(String(m)));
    }
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          method: req.method,
          contentType: req.headers['content-type'],
          form: new URLSearchParams(Buffer.concat(chunks).toString('utf8')),
        });
        handler(req, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/messages`;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise((r) => server.close(r));
  });

  it('envoie un POST formulaire avec les bons paramètres', async () => {
    await make().send('+2250700000044', `Eclesify : votre code est ${CODE}.`);
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].contentType).toContain('application/x-www-form-urlencoded');
    expect(seen[0].form.get('username')).toBe('bwantech');
    expect(seen[0].form.get('password')).toBe(PASSWORD);
    expect(seen[0].form.get('msisdn')).toBe('+2250700000044');
    expect(seen[0].form.get('sender')).toBe('TOOAUTO');
    expect(seen[0].form.get('msg')).toBe(`Eclesify : votre code est ${CODE}.`);
    expect(seen[0].form.get('uniqueid')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('normalise les numéros au format international', async () => {
    const s = make();
    expect(s.normalize('+225 07 00 00 00 44')).toBe('+2250700000044');
    expect(s.normalize('0700000044')).toBe('+2250700000044');
    expect(s.normalize('002250700000044')).toBe('+2250700000044');
    expect(s.normalize('2250700000044')).toBe('+2250700000044');
    expect(() => s.normalize('abc')).toThrow(SmsSendError);
    await expect(s.send('12', 'x')).rejects.toMatchObject({ retryable: false });
    expect(seen).toHaveLength(0);
  });

  it('erreur du fournisseur : non réessayée, numéro masqué, sans mot de passe ni code', async () => {
    handler = (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          results: [
            { code: '-2', reason: `bad number +2250700000044 ${CODE}` },
          ],
        }),
      );
    };
    const err = await make()
      .send('+2250700000044', `code ${CODE}`)
      .catch((e: unknown) => e as SmsSendError);
    expect(err).toBeInstanceOf(SmsSendError);
    expect((err as SmsSendError).retryable).toBe(false);
    expect((err as SmsSendError).message).toContain('code -2');
    expect(seen).toHaveLength(1);
    const all = logs.join('\n') + (err as Error).message;
    expect(all).toContain('+225070');
    expect(all).not.toContain('+2250700000044');
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(CODE);
  });

  it('5xx : nouvelle tentative avec le même uniqueid, puis succès sans renvoi', async () => {
    let n = 0;
    handler = (req, res) => {
      if (++n === 1) {
        res.statusCode = 503;
        res.end('indisponible');
      } else ok(res);
    };
    await make().send('+2250700000044', 'x');
    expect(seen).toHaveLength(2);
    expect(seen[1].form.get('uniqueid')).toBe(seen[0].form.get('uniqueid'));
  });

  it('réseau coupé : tentatives limitées', async () => {
    await new Promise((r) => server.close(r));
    server = http.createServer(); // pour l'afterEach
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const s = make({ url: 'http://127.0.0.1:1/messages' });
    await expect(s.send('+2250700000044', 'x')).rejects.toBeInstanceOf(
      SmsSendError,
    );
    expect(logs.filter((l) => l.includes('Échec réseau'))).toHaveLength(3);
  });

  it('délai maximal dépassé : erreur sans renvoi', async () => {
    handler = () => undefined; // ne répond jamais
    const started = Date.now();
    const err = await make({ timeoutSec: 0.3 })
      .send('+2250700000044', 'x')
      .catch((e: unknown) => e as SmsSendError);
    expect(Date.now() - started).toBeLessThan(3000);
    expect((err as SmsSendError).message).toContain('délai dépassé');
    expect((err as SmsSendError).retryable).toBe(false);
    expect(seen).toHaveLength(1);
  });

  describe('option SSL', () => {
    it('agent dédié seulement si MTARGET_VERIFY_SSL=false, sans toucher à l’environnement', () => {
      const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      expect(make({ verifySsl: true }).tlsAgent).toBeUndefined();
      const s = make({ verifySsl: false });
      expect(s.tlsAgent).toBeInstanceOf(https.Agent);
      expect(s.tlsAgent?.options.rejectUnauthorized).toBe(false);
      expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(before);
      expect(https.globalAgent.options.rejectUnauthorized).not.toBe(false);
      expect(logs.some((l) => l.includes('MTARGET_VERIFY_SSL=false'))).toBe(
        true,
      );
    });

    it('certificat auto-signé : refusé par défaut, accepté avec verifySsl=false', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtarget-'));
      const key = path.join(dir, 'k.pem');
      const crt = path.join(dir, 'c.pem');
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          key,
          '-out',
          crt,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
        ],
        { stdio: 'ignore' },
      );
      const tls = https.createServer(
        { key: fs.readFileSync(key), cert: fs.readFileSync(crt) },
        (req, res) => {
          req.resume();
          req.on('end', () => ok(res));
        },
      );
      await new Promise<void>((r) => tls.listen(0, '127.0.0.1', r));
      const u = `https://127.0.0.1:${(tls.address() as AddressInfo).port}/messages`;
      try {
        await expect(
          make({ url: u, verifySsl: true }).send('+2250700000044', 'x'),
        ).rejects.toBeInstanceOf(SmsSendError);
        await expect(
          make({ url: u, verifySsl: false }).send('+2250700000044', 'x'),
        ).resolves.toBeUndefined();
      } finally {
        tls.closeAllConnections();
        await new Promise((r) => tls.close(r));
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('validateEnv — mtarget', () => {
  const base = {
    DATABASE_URL: 'x',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    OTP_SECRET: 'b'.repeat(32),
    PRAYER_ENCRYPTION_KEY: 'c'.repeat(43) + '=',
    STORAGE_SIGNING_SECRET: 'd'.repeat(32),
    SMS_DRIVER: 'mtarget',
  };
  it('exige URL, identifiant, mot de passe et expéditeur', () => {
    expect(() => validateEnv(base)).toThrow(/MTARGET_URL/);
    expect(() =>
      validateEnv({
        ...base,
        MTARGET_URL: 'https://api-public-2.mtarget.fr/messages',
        MTARGET_USERNAME: 'u',
        MTARGET_PASSWORD: '',
        MTARGET_SENDER: 'TOOAUTO',
      }),
    ).toThrow(/MTARGET_PASSWORD/);
  });
  it('accepte la configuration complète ; MTARGET_VERIFY_SSL=false lu comme faux', () => {
    const env = validateEnv({
      ...base,
      MTARGET_URL: 'https://api-public-2.mtarget.fr/messages',
      MTARGET_USERNAME: 'u',
      MTARGET_PASSWORD: 'p',
      MTARGET_SENDER: 'TOOAUTO',
      MTARGET_TIMEOUT: '30',
      MTARGET_VERIFY_SSL: 'false',
    });
    expect(env.MTARGET_VERIFY_SSL).toBe(false);
    expect(env.MTARGET_TIMEOUT).toBe(30);
  });
});

import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MailMessage, MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestAppWithMail, randomCiPhone } from './helpers';

/**
 * Connexion et inscription par code e-mail, ajout de l'e-mail à un compte existant, numéro de
 * contact. Les e-mails sont capturés par un faux transport : aucun envoi réel.
 */
describe('Code de connexion par e-mail (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sent: MailMessage[];
  const tag = `ec${Date.now()}`;
  const api = () => request(app.getHttpServer());
  const email = (n: string) => `${tag}-${n}@exemple.com`;
  const flush = () => app.get(MailService).flush();
  const mailsTo = (to: string) => sent.filter((m) => m.to === to);
  const codeOf = (m: MailMessage | undefined): string => {
    const code = /\b(\d{6})\b/.exec(m?.text ?? '')?.[1];
    if (!code) throw new Error('aucun code dans le message');
    return code;
  };
  /** Demande un code et renvoie celui du dernier e-mail reçu. */
  const requestCode = async (
    to: string,
    headers: Record<string, string> = {},
  ) => {
    const res = await api()
      .post('/api/v1/auth/email-code/request')
      .set(headers)
      .send({ email: to })
      .expect(200);
    await flush();
    return { res, code: codeOf(mailsTo(to).at(-1)) };
  };
  const backdate = (to: string, purpose = 'LOGIN') =>
    prisma.emailCode.updateMany({
      where: { email: to, purpose: purpose as never },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
  const verify = (to: string, code: string, headers = {}) =>
    api()
      .post('/api/v1/auth/email-code/verify')
      .set(headers)
      .send({ email: to, code });
  const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

  beforeAll(async () => {
    ({ app, sent } = await createTestAppWithMail());
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: {
        OR: [
          { email: { startsWith: tag } },
          { contactPhone: { not: null }, firstName: { startsWith: tag } },
          { firstName: { startsWith: tag } },
        ],
      },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.emailCode.deleteMany({
      where: { email: { startsWith: tag } },
    });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.authToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  describe('inscription puis connexion', () => {
    const to = email('signup');
    let userId: string;

    it('envoie un e-mail soigné avec le code, sans stocker le code en clair', async () => {
      const { res, code } = await requestCode(to);
      expect(res.body.codeLength).toBe(6);
      expect(res.body.retryAfterSec).toBe(60);
      const mail = mailsTo(to)[0];
      expect(mail.subject).toBe(`Votre code Eclesify : ${code}`);
      expect(mail.html).toContain('Ne communiquez jamais ce code');
      expect(mail.html).toContain('10 minutes');
      expect(mail.html).toContain(`>${code}</td>`);
      const stored = await prisma.emailCode.findFirstOrThrow({
        where: { email: to },
      });
      expect(stored.codeHash).not.toContain(code);
      expect(stored.attempts).toBe(0);
      const ttl = stored.expiresAt.getTime() - Date.now();
      expect(ttl).toBeGreaterThan(9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(10 * 60_000);
    });

    it('crée le compte avec l’e-mail vérifié et signale isNew / profileComplete', async () => {
      const code = codeOf(mailsTo(to)[0]);
      const res = await verify(to, code).expect(200);
      expect(res.body.isNew).toBe(true);
      expect(res.body.profileComplete).toBe(false);
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: to },
      });
      userId = user.id;
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(user.phone).toBeNull();
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(200);
      expect(me.body.email).toBe(to);
      expect(me.body.emailVerified).toBe(true);
      expect(me.body.emailVerificationRequired).toBe(false);
      // prénom et nom ensuite
      await api()
        .patch('/api/v1/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .send({ firstName: `${tag}Awa`, lastName: 'Koné' })
        .expect(200);
    });

    it('le code est à usage unique', async () => {
      const code = codeOf(mailsTo(to)[0]);
      await verify(to, code).expect(400);
    });

    it('reconnecte ensuite le même compte (isNew faux, profil complet)', async () => {
      await backdate(to);
      const { code } = await requestCode(to);
      const res = await verify(to, code.toString()).expect(200);
      expect(res.body.isNew).toBe(false);
      expect(res.body.profileComplete).toBe(true);
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: to },
      });
      expect(user.id).toBe(userId);
    });

    it('accepte une adresse en majuscules ou avec des espaces', async () => {
      await backdate(to);
      await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: `  ${to.toUpperCase()} ` })
        .expect(200);
      await flush();
      const code = codeOf(mailsTo(to).at(-1));
      await verify(` ${to.toUpperCase()}`, code).expect(200);
      expect(await prisma.user.count({ where: { email: to } })).toBe(1);
    });

    it('refuse une adresse ou un code mal formés', async () => {
      await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: 'pas-une-adresse' })
        .expect(400);
      await verify(to, '12ab56').expect(400);
      await verify(to, '12345').expect(400);
    });
  });

  describe('code faux, expiré, épuisé ou remplacé', () => {
    it('refuse un code faux et indique CODE_INVALID', async () => {
      const to = email('wrong');
      const { code } = await requestCode(to);
      const res = await verify(to, wrongCode(code)).expect(400);
      expect(res.body.code).toBe('CODE_INVALID');
      expect(await prisma.user.count({ where: { email: to } })).toBe(0);
      // le bon code passe encore
      await verify(to, code).expect(200);
    });

    it('refuse un code expiré (CODE_EXPIRED)', async () => {
      const to = email('expired');
      const { code } = await requestCode(to);
      await prisma.emailCode.updateMany({
        where: { email: to },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await verify(to, code).expect(400);
      expect(res.body.code).toBe('CODE_EXPIRED');
    });

    it('bloque le code après 5 essais ratés, même avec le bon code', async () => {
      const to = email('exhausted');
      const { code } = await requestCode(to);
      for (let i = 0; i < 4; i++) {
        const r = await verify(to, wrongCode(code)).expect(400);
        expect(r.body.code).toBe('CODE_INVALID');
      }
      const fifth = await verify(to, wrongCode(code)).expect(400);
      expect(fifth.body.code).toBe('CODE_EXHAUSTED');
      const res = await verify(to, code).expect(400);
      expect(res.body.code).toBe('CODE_EXHAUSTED');
      expect(await prisma.user.count({ where: { email: to } })).toBe(0);
    });

    it('une nouvelle demande remplace le code précédent', async () => {
      const to = email('replace');
      const first = await requestCode(to);
      await backdate(to);
      const second = await requestCode(to);
      expect(second.code).not.toBe(first.code);
      await verify(to, first.code).expect(400);
      const res = await verify(to, second.code).expect(200);
      expect(res.body.isNew).toBe(true);
    });
  });

  describe('limites et discrétion', () => {
    it('répond de la même façon que l’adresse soit connue ou non', async () => {
      const known = email('known');
      const unknown = email('unknown');
      const { code } = await requestCode(known);
      await verify(known, code).expect(200);
      await backdate(known);
      const a = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: known })
        .expect(200);
      const b = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: unknown })
        .expect(200);
      expect(a.body).toEqual(b.body);
      // et mêmes limites : un second envoi immédiat est refusé dans les deux cas
      const a2 = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: known })
        .expect(429);
      const b2 = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: unknown })
        .expect(429);
      expect(a2.body.message).toBe(b2.body.message);
      expect(a2.body.retryAfterSec).toBeGreaterThan(0);
      // un code erroné ne révèle rien non plus
      await flush();
      const w1 = await verify(known, '000000').expect(400);
      const w2 = await verify(unknown, '000000').expect(400);
      expect(w1.body.code).toBe(w2.body.code);
      // rien n'a été créé pour l'adresse inconnue
      expect(await prisma.user.count({ where: { email: unknown } })).toBe(0);
    });

    it('limite le renvoi : 1 par minute, 5 par heure', async () => {
      const to = email('limit');
      await requestCode(to);
      const tooSoon = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: to })
        .expect(429);
      expect(tooSoon.body.retryAfterSec).toBeGreaterThan(0);
      expect(tooSoon.body.retryAfterSec).toBeLessThanOrEqual(60);
      expect(mailsTo(to)).toHaveLength(1);
      for (let i = 0; i < 4; i++) {
        await backdate(to);
        await requestCode(to);
      }
      await backdate(to);
      const hourly = await api()
        .post('/api/v1/auth/email-code/request')
        .send({ email: to })
        .expect(429);
      expect(hourly.body.retryAfterSec).toBeGreaterThan(60);
      expect(mailsTo(to)).toHaveLength(5);
    });
  });

  describe('compte avec un numéro seulement', () => {
    const to = email('phoneonly');
    const phone = randomCiPhone();
    let access: string;
    let userId: string;

    beforeAll(async () => {
      const res = await api()
        .post('/api/v1/auth/otp/verify')
        .send({ country: 'CI', phone, code: '2604' })
        .expect(200);
      access = res.body.accessToken;
      userId = (
        await prisma.user.findUniqueOrThrow({
          where: { phone: `+225${phone}` },
        })
      ).id;
      await prisma.user.update({
        where: { id: userId },
        data: { firstName: `${tag}Moussa` },
      });
    });

    it('ajoute son e-mail par code, puis se connecte par e-mail sur le même compte', async () => {
      const authed = (r: request.Test) =>
        r.set('Authorization', `Bearer ${access}`);
      const req = await authed(api().post('/api/v1/auth/me/email/request'))
        .send({ email: to.toUpperCase() })
        .expect(200);
      expect(req.body.email).toBe(to);
      await flush();
      const code = codeOf(mailsTo(to)[0]);
      // mauvais code d'abord
      const bad = await authed(api().post('/api/v1/auth/me/email/verify'))
        .send({ code: wrongCode(code) })
        .expect(400);
      expect(bad.body.code).toBe('CODE_INVALID');
      const ok = await authed(api().post('/api/v1/auth/me/email/verify'))
        .send({ code })
        .expect(200);
      expect(ok.body).toEqual({ email: to, emailVerified: true });
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      expect(user.email).toBe(to);
      expect(user.emailVerifiedAt).not.toBeNull();

      // connexion par e-mail : même compte, pas de nouveau compte
      const login = await requestCode(to);
      const res = await verify(to, login.code).expect(200);
      expect(res.body.isNew).toBe(false);
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${res.body.accessToken}`)
        .expect(200);
      expect(me.body.id).toBe(userId);
      expect(me.body.phone).toBe(`+225${phone}`);
    });

    it('refuse une adresse déjà utilisée par un autre compte, avec un message clair', async () => {
      const taken = email('signup');
      const before = mailsTo(taken).length;
      const res = await api()
        .post('/api/v1/auth/me/email/request')
        .set('Authorization', `Bearer ${access}`)
        .send({ email: taken })
        .expect(409);
      expect(res.body.message).toBe(
        'Cette adresse e-mail est déjà utilisée par un autre compte.',
      );
      const en = await api()
        .post('/api/v1/auth/me/email/request?lang=en')
        .set('Authorization', `Bearer ${access}`)
        .send({ email: taken })
        .expect(409);
      expect(en.body.message).toBe(
        'This email address is already used by another account.',
      );
      await flush();
      expect(mailsTo(taken)).toHaveLength(before);
    });

    it('exige d’être connecté', async () => {
      await api()
        .post('/api/v1/auth/me/email/request')
        .send({ email: email('x') })
        .expect(401);
      await api()
        .post('/api/v1/auth/me/email/verify')
        .send({ code: '123456' })
        .expect(401);
    });
  });

  describe('numéro de contact', () => {
    it('un numéro saisi depuis le site ne permet pas de se connecter à l’app par SMS', async () => {
      const to = email('contact');
      const victimPhone = randomCiPhone();
      const { code } = await requestCode(to);
      const session = await verify(to, code).expect(200);
      const auth = { Authorization: `Bearer ${session.body.accessToken}` };

      const patched = await api()
        .patch('/api/v1/auth/me')
        .set(auth)
        .send({ contactPhone: victimPhone, contactCountry: 'CI' })
        .expect(200);
      expect(patched.body.contactPhone).toBe(`+225${victimPhone}`);
      expect(patched.body.phone).toBeNull();
      const mine = await prisma.user.findUniqueOrThrow({
        where: { email: to },
      });
      expect(mine.phone).toBeNull();

      // Le titulaire réel du numéro se connecte dans l'app : il obtient SON compte
      const app1 = await api()
        .post('/api/v1/auth/otp/verify')
        .send({ country: 'CI', phone: victimPhone, code: '2604' })
        .expect(200);
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${app1.body.accessToken}`)
        .expect(200);
      expect(me.body.id).not.toBe(mine.id);
      expect(me.body.email).toBeNull();
      expect(me.body.contactPhone).toBeNull();
      await prisma.refreshToken.deleteMany({ where: { userId: me.body.id } });
      await prisma.user.deleteMany({ where: { id: me.body.id } });

      // Un numéro invalide est refusé ; "" l'efface
      await api()
        .patch('/api/v1/auth/me')
        .set(auth)
        .send({ contactPhone: '12', contactCountry: 'CI' })
        .expect(400);
      const cleared = await api()
        .patch('/api/v1/auth/me')
        .set(auth)
        .send({ contactPhone: '' })
        .expect(200);
      expect(cleared.body.contactPhone).toBeNull();
    });
  });

  describe('SMS inchangé', () => {
    it('l’OTP SMS fonctionne comme avant', async () => {
      const phone = randomCiPhone();
      const req = await api()
        .post('/api/v1/auth/otp/request')
        .send({ country: 'CI', phone })
        .expect(200);
      expect(req.body.phone).toBe(`+225${phone}`);
      expect(req.body.message).toBe('Code envoyé par SMS.');
      await api()
        .post('/api/v1/auth/otp/verify')
        .send({ country: 'CI', phone, code: '0000' })
        .expect(401);
      const ok = await api()
        .post('/api/v1/auth/otp/verify')
        .send({ country: 'CI', phone, code: '2604' })
        .expect(200);
      expect(ok.body.accessToken).toBeDefined();
      expect(ok.body.isNew).toBeUndefined();
      const user = await prisma.user.findUniqueOrThrow({
        where: { phone: `+225${phone}` },
      });
      expect(user.email).toBeNull();
      await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    });
  });

  describe('compte créé avec un mot de passe et jamais vérifié', () => {
    it('la vérification par code marque l’adresse vérifiée et retire l’ancien mot de passe', async () => {
      const to = email('legacy');
      const reg = await api()
        .post('/api/v1/auth/register')
        .send({
          email: to,
          password: 'motdepasse-solide',
          firstName: `${tag}Leg`,
          lastName: 'Acy',
        })
        .expect(201);
      const { code } = await requestCode(to);
      const res = await verify(to, code).expect(200);
      expect(res.body.isNew).toBe(false);
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: to },
      });
      expect(user.emailVerifiedAt).not.toBeNull();
      expect(user.passwordHash).toBeNull();
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: reg.body.refreshToken })
        .expect(401);
    });
  });

  describe('messages en anglais', () => {
    it('code faux, expiré, épuisé et limites en anglais', async () => {
      const en = { 'Accept-Language': 'en' };
      const to = email('english');
      const { res, code } = await requestCode(to, en);
      expect(res.body.message).toContain('If this address is valid');
      expect(mailsTo(to)[0].subject).toBe(`Your Eclesify code: ${code}`);
      expect(mailsTo(to)[0].html).toContain('Never share this code');
      const wrong = await verify(to, wrongCode(code), en).expect(400);
      expect(wrong.body.message).toBe(
        'That code isn’t right. Check it and try again.',
      );
      const soon = await api()
        .post('/api/v1/auth/email-code/request')
        .set(en)
        .send({ email: to })
        .expect(429);
      expect(soon.body.message).toMatch(
        /^Wait \d+ s before requesting a new code\.$/,
      );
      await prisma.emailCode.updateMany({
        where: { email: to },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await verify(to, code, en).expect(400);
      expect(expired.body.message).toBe(
        'This code has expired. Please request a new one.',
      );
      const invalid = await api()
        .post('/api/v1/auth/email-code/request')
        .set(en)
        .send({ email: 'nope' })
        .expect(400);
      expect(invalid.body.message).not.toMatch(/[éèà]/);
    });
  });
});

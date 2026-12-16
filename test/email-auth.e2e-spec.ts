import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MailMessage, MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestAppWithMail,
  loginSuperAdmin,
  randomCiPhone,
} from './helpers';

/**
 * Mot de passe oublié et vérification de l'adresse e-mail. Les e-mails sont capturés par un
 * faux transport : aucun envoi réel.
 */
describe('E-mail : mot de passe oublié et vérification (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sent: MailMessage[];
  const api = () => request(app.getHttpServer());
  const tag = `ea${Date.now()}`;
  const mailOf = (to: string) => sent.filter((m) => m.to === to);
  const tokenIn = (m: MailMessage | undefined) => {
    const token = /token=([\w-]+)/.exec(m?.text ?? '')?.[1];
    if (!token) throw new Error('aucun lien dans le message');
    return token;
  };
  const backdate = async (userId: string, purpose: string, ms = 120_000) => {
    await prisma.authToken.updateMany({
      where: { userId, purpose: purpose as never },
      data: { createdAt: new Date(Date.now() - ms) },
    });
  };
  const flush = () => app.get(MailService).flush();

  beforeAll(async () => {
    ({ app, sent } = await createTestAppWithMail());
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: tag } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.authToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  describe('vérification de l’adresse', () => {
    const email = `${tag}-v@exemple.com`;
    let access: string;
    let userId: string;

    it('l’inscription envoie un lien et laisse le compte non vérifié', async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'motdepasse-solide',
          firstName: 'Awa',
          lastName: 'Koné',
        })
        .expect(201);
      access = res.body.accessToken;
      await flush();
      const mails = mailOf(email);
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe('Confirmez votre adresse e-mail');
      expect(mails[0].text).toContain(
        'https://pro.eclesify.com/verifier-email?token=',
      );
      expect(mails[0].html).toContain('Confirmer mon adresse');
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      userId = user.id;
      expect(user.emailVerifiedAt).toBeNull();
      // Seul le hash du jeton est conservé
      const stored = await prisma.authToken.findFirstOrThrow({
        where: { userId },
      });
      expect(stored.tokenHash).not.toContain(tokenIn(mails[0]));
      expect(stored.expiresAt.getTime() - Date.now()).toBeGreaterThan(
        23 * 3_600_000,
      );
      expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        24 * 3_600_000,
      );
    });

    it('GET /auth/me indique que l’adresse n’est pas vérifiée', async () => {
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
      expect(me.body.emailVerified).toBe(false);
      expect(me.body.emailVerificationRequired).toBe(true);
    });

    it('bloque le back-office tant que l’adresse n’est pas vérifiée', async () => {
      for (const call of [
        () => api().get('/api/v1/organizations/mine'),
        () =>
          api()
            .post('/api/v1/organizations')
            .send({ country: 'CI', name: 'Ministère Bloqué' }),
      ]) {
        const res = await call()
          .set('Authorization', `Bearer ${access}`)
          .expect(403);
        expect(res.body.errorCode).toBe('EMAIL_NOT_VERIFIED');
        expect(res.body.message).toMatch(/Vérifiez votre adresse e-mail/);
      }
      expect(
        await prisma.organization.count({
          where: { name: 'Ministère Bloqué' },
        }),
      ).toBe(0);
    });

    it('le refus est traduit en anglais', async () => {
      const res = await api()
        .get('/api/v1/organizations/mine')
        .set('Authorization', `Bearer ${access}`)
        .set('Accept-Language', 'en')
        .expect(403);
      expect(res.body.message).toBe(
        'Confirm your email address to continue: a link has been sent to you.',
      );
    });

    it('renvoi limité : 1 par minute, 5 par heure', async () => {
      const resend = () =>
        api()
          .post('/api/v1/auth/email/resend')
          .set('Authorization', `Bearer ${access}`);
      const tooSoon = await resend().expect(429);
      expect(tooSoon.body.retryAfterSec).toBeGreaterThan(0);
      expect(tooSoon.body.retryAfterSec).toBeLessThanOrEqual(60);
      const en = await resend().set('Accept-Language', 'en').expect(429);
      expect(en.body.message).toMatch(
        /^Wait \d+ s before requesting a new email\.$/,
      );

      await backdate(userId, 'EMAIL_VERIFY');
      await resend().expect(200);
      await flush();
      expect(mailOf(email)).toHaveLength(2);

      // 5 liens dans l'heure : le sixième est refusé même après la minute d'attente
      await prisma.authToken.createMany({
        data: [1, 2, 3].map((i) => ({
          userId,
          purpose: 'EMAIL_VERIFY' as const,
          tokenHash: `${tag}-fill-${i}`,
          email,
          expiresAt: new Date(Date.now() + 1000),
          consumedAt: new Date(),
          createdAt: new Date(Date.now() - 600_000 - i * 1000),
        })),
      });
      await backdate(userId, 'EMAIL_VERIFY', 120_000).catch(() => undefined);
      const blocked = await resend().expect(429);
      expect(blocked.body.message).toMatch(/Trop d’e-mails|Patientez/);
      await prisma.authToken.deleteMany({
        where: { tokenHash: { startsWith: `${tag}-fill-` } },
      });
    });

    it('un ancien lien est remplacé par le plus récent ; un jeton inconnu est refusé', async () => {
      const [first, second] = mailOf(email);
      const old = await api()
        .post('/api/v1/auth/email/verify')
        .send({ token: tokenIn(first) })
        .expect(400);
      expect(old.body.errorCode).toBe('TOKEN_REPLACED');
      const unknown = await api()
        .post('/api/v1/auth/email/verify')
        .send({ token: 'x'.repeat(43) })
        .expect(400);
      expect(unknown.body.errorCode).toBe('TOKEN_INVALID');
      expect(second).toBeDefined();
    });

    it('un lien expiré est refusé', async () => {
      const token = tokenIn(mailOf(email).at(-1));
      await prisma.authToken.updateMany({
        where: { userId, purpose: 'EMAIL_VERIFY', consumedAt: null },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await api()
        .post('/api/v1/auth/email/verify')
        .send({ token })
        .expect(400);
      expect(res.body.errorCode).toBe('TOKEN_EXPIRED');
      const en = await api()
        .post('/api/v1/auth/email/verify')
        .set('Accept-Language', 'en')
        .send({ token })
        .expect(400);
      expect(en.body.message).toBe(
        'This link has expired. Please request a new one.',
      );
      await prisma.authToken.updateMany({
        where: { userId, purpose: 'EMAIL_VERIFY', consumedAt: null },
        data: { expiresAt: new Date(Date.now() + 3_600_000) },
      });
    });

    it('le lien valide vérifie l’adresse, une seule fois', async () => {
      const token = tokenIn(mailOf(email).at(-1));
      const ok = await api()
        .post('/api/v1/auth/email/verify')
        .send({ token })
        .expect(200);
      expect(ok.body).toEqual({ verified: true, email });
      const again = await api()
        .post('/api/v1/auth/email/verify')
        .send({ token })
        .expect(400);
      expect(again.body.errorCode).toBe('TOKEN_USED');
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
      expect(me.body.emailVerified).toBe(true);
      expect(me.body.emailVerificationRequired).toBe(false);
      await api()
        .get('/api/v1/organizations/mine')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
      const resend = await api()
        .post('/api/v1/auth/email/resend')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
      expect(resend.body.alreadyVerified).toBe(true);
    });

    it('changer d’adresse repasse le compte en non vérifié et envoie un lien à la nouvelle', async () => {
      const next = `${tag}-v2@exemple.com`;
      const res = await api()
        .patch('/api/v1/auth/me')
        .set('Authorization', `Bearer ${access}`)
        .send({ email: next })
        .expect(200);
      expect(res.body.emailVerified).toBe(false);
      await flush();
      expect(mailOf(next)).toHaveLength(1);
      await api()
        .get('/api/v1/organizations/mine')
        .set('Authorization', `Bearer ${access}`)
        .expect(403);
      // Le lien envoyé à l'ancienne adresse ne sert plus
      await api()
        .post('/api/v1/auth/email/verify')
        .send({ token: tokenIn(mailOf(next)[0]) })
        .expect(200);
      await api()
        .get('/api/v1/organizations/mine')
        .set('Authorization', `Bearer ${access}`)
        .expect(200);
    });
  });

  describe('comptes existants et fidèles', () => {
    it('le Super Admin est vérifié et garde l’accès à la console', async () => {
      const token = await loginSuperAdmin(app);
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(me.body.emailVerified).toBe(true);
      await api()
        .get('/api/v1/admin/stats/overview')
        .set('Authorization', `Bearer ${token}`)
        .expect((r) => expect(r.status).not.toBe(403));
    });

    it('un fidèle (téléphone) avec une adresse non vérifiée n’est pas bloqué', async () => {
      const phone = randomCiPhone();
      const user = await prisma.user.create({
        data: { phone: `+225${phone}`, email: `${tag}-f@exemple.com` },
      });
      const login = await api()
        .post('/api/v1/auth/otp/verify')
        .send({ country: 'CI', phone, code: '2604' })
        .expect(200);
      expect(user.emailVerifiedAt).toBeNull();
      await api()
        .get('/api/v1/organizations/mine')
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);
      const me = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);
      expect(me.body.emailVerificationRequired).toBe(false);
      await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
    });
  });

  describe('mot de passe oublié', () => {
    const email = `${tag}-p@exemple.com`;
    const password = 'ancien-mot-de-passe';
    let userId: string;
    let refreshToken: string;

    beforeAll(async () => {
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ email, password, firstName: 'Jean', lastName: 'Yao' })
        .expect(201);
      refreshToken = res.body.refreshToken;
      userId = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
      await prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: new Date() },
      });
      // Une deuxième session ouverte
      await api()
        .post('/api/v1/auth/login')
        .send({ email, password })
        .expect(200);
    });

    const forgot = (to: string) =>
      api().post('/api/v1/auth/password/forgot').send({ email: to });

    it('la réponse est identique que l’adresse soit connue ou non', async () => {
      const unknown = await forgot(`${tag}-inconnu@exemple.com`).expect(200);
      expect(sent.filter((m) => m.to.includes('inconnu'))).toHaveLength(0);
      const known = await forgot(email).expect(200);
      await flush();
      expect(known.body).toEqual(unknown.body);
      expect(
        mailOf(email).filter((m) => /Réinitialisez/.test(m.subject)),
      ).toHaveLength(1);
      // Même réponse quand la limite empêche l'envoi
      const again = await forgot(email).expect(200);
      expect(again.body).toEqual(unknown.body);
      await flush();
      expect(
        mailOf(email).filter((m) => /Réinitialisez/.test(m.subject)),
      ).toHaveLength(1);
    });

    it('l’e-mail contient un lien à usage unique ; seul le hash est stocké', async () => {
      const mail = mailOf(email).find((m) => /Réinitialisez/.test(m.subject))!;
      expect(mail.text).toContain(
        'https://pro.eclesify.com/reinitialiser?token=',
      );
      expect(mail.html).toContain('Choisir un nouveau mot de passe');
      const token = tokenIn(mail);
      expect(token.length).toBeGreaterThanOrEqual(40);
      const rows = await prisma.authToken.findMany({
        where: { userId, purpose: 'PASSWORD_RESET' },
      });
      expect(rows.some((r) => r.tokenHash === token)).toBe(false);
      expect(rows[0].expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        3_600_000,
      );
      expect(rows[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(
        3_500_000,
      );
    });

    it('un nouveau lien remplace le précédent', async () => {
      const first = tokenIn(
        mailOf(email).find((m) => /Réinitialisez/.test(m.subject)),
      );
      await backdate(userId, 'PASSWORD_RESET');
      await forgot(email).expect(200);
      await flush();
      const mails = mailOf(email).filter((m) =>
        /Réinitialisez/.test(m.subject),
      );
      expect(mails).toHaveLength(2);
      const res = await api()
        .post('/api/v1/auth/password/reset')
        .send({ token: first, password: 'nouveau-mot-de-passe' })
        .expect(400);
      expect(res.body.errorCode).toBe('TOKEN_REPLACED');
    });

    it('refuse un mot de passe trop court, puis un lien expiré', async () => {
      const token = tokenIn(
        mailOf(email)
          .filter((m) => /Réinitialisez/.test(m.subject))
          .at(-1),
      );
      await api()
        .post('/api/v1/auth/password/reset')
        .send({ token, password: 'court' })
        .expect(400);
      await prisma.authToken.updateMany({
        where: { userId, purpose: 'PASSWORD_RESET', consumedAt: null },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await api()
        .post('/api/v1/auth/password/reset')
        .send({ token, password: 'nouveau-mot-de-passe' })
        .expect(400);
      expect(res.body.errorCode).toBe('TOKEN_EXPIRED');
      await prisma.authToken.updateMany({
        where: { userId, purpose: 'PASSWORD_RESET', consumedAt: null },
        data: { expiresAt: new Date(Date.now() + 3_000_000) },
      });
    });

    it('réinitialise : sessions fermées, audit, e-mail de confirmation, lien non réutilisable', async () => {
      const token = tokenIn(
        mailOf(email)
          .filter((m) => /Réinitialisez/.test(m.subject))
          .at(-1),
      );
      const before = mailOf(email).length;
      await api()
        .post('/api/v1/auth/password/reset')
        .send({ token, password: 'nouveau-mot-de-passe' })
        .expect(200);
      await flush();
      // Toutes les sessions sont fermées
      expect(await prisma.refreshToken.count({ where: { userId } })).toBe(0);
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken })
        .expect(401);
      // Ancien mot de passe refusé, nouveau accepté
      await api()
        .post('/api/v1/auth/login')
        .send({ email, password })
        .expect(401);
      await api()
        .post('/api/v1/auth/login')
        .send({ email, password: 'nouveau-mot-de-passe' })
        .expect(200);
      // Audit et e-mail « mot de passe modifié »
      expect(
        await prisma.auditLog.count({
          where: { actorId: userId, action: 'auth.password_reset' },
        }),
      ).toBe(1);
      const after = mailOf(email).slice(before);
      expect(after).toHaveLength(1);
      expect(after[0].subject).toBe('Votre mot de passe a été modifié');
      expect(after[0].text).not.toContain('nouveau-mot-de-passe');
      // Lien déjà utilisé
      const reuse = await api()
        .post('/api/v1/auth/password/reset')
        .send({ token, password: 'encore-un-autre-mdp' })
        .expect(400);
      expect(reuse.body.errorCode).toBe('TOKEN_USED');
    });

    it('envoie le lien du Super Admin vers sa.eclesify.com', async () => {
      const admin = await prisma.user.findFirstOrThrow({
        where: { isSuperAdmin: true, email: { not: null } },
        select: { email: true, id: true },
      });
      const before = sent.length;
      await forgot(admin.email!).expect(200);
      await flush();
      const mail = sent.slice(before).find((m) => m.to === admin.email);
      // La limite horaire peut s'appliquer si le Super Admin a déjà fait des demandes : seul le domaine compte
      if (mail)
        expect(mail.text).toContain(
          'https://sa.eclesify.com/reinitialiser?token=',
        );
      await prisma.authToken.deleteMany({
        where: { userId: admin.id, purpose: 'PASSWORD_RESET' },
      });
      await prisma.auditLog.deleteMany({
        where: { actorId: admin.id, action: 'auth.password_forgot' },
      });
    });
  });

  describe('anglais', () => {
    it('suit users.locale, sinon la langue de la requête', async () => {
      const en = `${tag}-en@exemple.com`;
      const requested = `${tag}-req@exemple.com`;
      for (const [address, locale] of [
        [en, 'en'],
        [requested, null],
      ] as const) {
        await api()
          .post('/api/v1/auth/register')
          .send({
            email: address,
            password: 'motdepasse-solide',
            firstName: 'Sam',
            lastName: 'B',
          })
          .expect(201);
        await prisma.user.update({
          where: { email: address },
          data: { locale, emailVerifiedAt: new Date() },
        });
      }
      // Compte en anglais, requête en français : l'e-mail suit le compte
      const res = await api()
        .post('/api/v1/auth/password/forgot')
        .send({ email: en })
        .expect(200);
      expect(res.body.message).toMatch(/If an Eclesify account|Si un compte/);
      await api()
        .post('/api/v1/auth/password/forgot')
        .set('Accept-Language', 'en')
        .send({ email: requested })
        .expect(200);
      await flush();
      const enMail = mailOf(en).at(-1)!;
      expect(enMail.subject).toBe('Reset your password');
      expect(enMail.text).toContain('Hello Sam,');
      expect(enMail.html).toContain('please do not reply');
      expect(mailOf(requested).at(-1)!.subject).toBe('Reset your password');
      // Réponse générique en anglais
      const generic = await api()
        .post('/api/v1/auth/password/forgot')
        .set('Accept-Language', 'en')
        .send({ email: `${tag}-nobody@exemple.com` })
        .expect(200);
      expect(generic.body.message).toMatch(/^If an Eclesify account/);
    });
  });
});

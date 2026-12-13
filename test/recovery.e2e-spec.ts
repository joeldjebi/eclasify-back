import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { MailMessage, MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, randomCiPhone } from './helpers';

/**
 * Récupération du compte (numéro perdu) : code par e-mail, puis nouveau numéro confirmé par SMS.
 * Les e-mails ne partent pas : MailService.queue est intercepté.
 */
describe('Récupération du compte (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sent: MailMessage[];
  const api = () => request(app.getHttpServer());
  const tag = `rec${Date.now()}`;
  const email = `${tag}@exemple.com`;
  let user: { id: string; refreshToken: string };

  const lastCode = () => {
    const mail = sent.at(-1);
    const code = /(\d{6})/.exec(mail?.subject ?? '')?.[1];
    if (!code) throw new Error('aucun code envoyé');
    return code;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    sent = [];
    jest
      .spyOn(app.get(MailService), 'queue')
      .mockImplementation((m: MailMessage) => void sent.push(m));
    const u = await prisma.user.create({
      data: {
        phone: `+225${randomCiPhone()}`,
        email,
        firstName: 'Awa',
        // Suppression programmée : la récupération l'annule aussi
        deletionScheduledAt: new Date(Date.now() + 86_400_000),
      },
    });
    const tokens = await app.get(TokenService).issue(u.id);
    user = { id: u.id, refreshToken: tokens.refreshToken };
  });

  afterAll(async () => {
    await app.close();
  });

  let generic: unknown;

  it('adresse inconnue : réponse générique, aucun e-mail', async () => {
    const res = await api()
      .post('/api/v1/auth/recovery/request')
      .send({ email: `inconnu-${email}` })
      .expect(200);
    generic = res.body;
    expect(res.body.retryAfterSec).toBe(60);
    expect(res.body.message).toMatch(/Si un compte/);
    expect(sent).toHaveLength(0);
  });

  it('adresse connue : même réponse, code à 6 chiffres envoyé par e-mail', async () => {
    const res = await api()
      .post('/api/v1/auth/recovery/request')
      .send({ email: email.toUpperCase() })
      .expect(200);
    expect(res.body).toEqual(generic);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    expect(sent[0].text).toContain(lastCode());
  });

  it('nouvelle demande dans la minute : même réponse, pas de nouvel e-mail', async () => {
    const res = await api()
      .post('/api/v1/auth/recovery/request')
      .set('X-Forwarded-For', '203.0.113.8')
      .send({ email })
      .expect(200);
    expect(res.body).toEqual(generic);
    expect(sent).toHaveLength(1);
  });

  it('vérification du code : mauvais code ou adresse inconnue → même erreur', async () => {
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    const a = await api()
      .post('/api/v1/auth/recovery/check')
      .send({ email, code: wrong })
      .expect(401);
    const b = await api()
      .post('/api/v1/auth/recovery/check')
      .send({ email: `inconnu-${email}`, code: lastCode() })
      .expect(401);
    expect(a.body.message).toBe(b.body.message);
    await api()
      .post('/api/v1/auth/recovery/check')
      .send({ email, code: lastCode() })
      .expect(200, { valid: true });
  });

  it('nouveau numéro : code SMS faux, numéro pris, puis succès', async () => {
    const newPhone = randomCiPhone();
    const taken = randomCiPhone();
    await prisma.user.create({ data: { phone: `+225${taken}` } });
    const otp = await api()
      .post('/api/v1/auth/otp/request')
      .send({ country: 'CI', phone: newPhone })
      .expect(200);
    expect(otp.body.retryAfterSec).toBe(60);

    const body = {
      email,
      code: lastCode(),
      country: 'CI',
      newPhone,
      phoneCode: '2604',
    };
    await api()
      .post('/api/v1/auth/recovery/verify')
      .send({ ...body, phoneCode: '0000' })
      .expect(401);
    await api()
      .post('/api/v1/auth/recovery/verify')
      .send({ ...body, newPhone: taken })
      .expect(409);

    const res = await api()
      .post('/api/v1/auth/recovery/verify')
      .send(body)
      .expect(200);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.deletionCancelled).toBe(true);
    const me = await api()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
    expect(me.body.id).toBe(user.id);
    expect(me.body.phone).toBe(`+225${newPhone}`);
    expect(me.body.deletionScheduledAt).toBeNull();

    // L'ancienne session (téléphone perdu) est fermée ; le code e-mail ne resert pas
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(401);
    await api().post('/api/v1/auth/recovery/verify').send(body).expect(401);
    // E-mail d'avertissement
    expect(sent.at(-1)?.subject).toMatch(/numéro a été changé/);
  });

  it('limite par adresse IP : 5 demandes par heure (message en français)', async () => {
    // Trafic venant d'Internet (via Apache, avec X-Forwarded-For) : 5 demandes passent, la 6e est freinée.
    // Une demande avec X-Forwarded-For a déjà été faite plus haut ; les appels internes sans
    // X-Forwarded-For (site web côté serveur) ne sont pas comptés.
    for (let i = 0; i < 4; i++) {
      await api()
        .post('/api/v1/auth/recovery/request')
        .set('X-Forwarded-For', '203.0.113.8')
        .send({ email: `autre${i}-${email}` })
        .expect(200);
    }
    const res = await api()
      .post('/api/v1/auth/recovery/request')
      .set('X-Forwarded-For', '203.0.113.8')
      .send({ email })
      .expect(429);
    expect(res.body.message).toMatch(/Patientez quelques secondes/);
  });
});

import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import {
  createTestApp,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

describe('Mon profil (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('un compte créé par téléphone complète son nom, ajoute un e-mail et un mot de passe', async () => {
    const phone = randomCiPhone();
    const token = await loginWithOtp(app, phone);

    const before = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(before.body.firstName).toBeNull();
    expect(before.body.hasPassword).toBe(false);
    expect(before.body.passwordHash).toBeUndefined();

    // Pas de mot de passe sans e-mail
    await api()
      .post('/api/v1/auth/me/password')
      .set(bearer(token))
      .send({ newPassword: 'motdepasse-solide' })
      .expect(400);

    const email = `profil-${Date.now()}@test.local`;
    const updated = await api()
      .patch('/api/v1/auth/me')
      .set(bearer(token))
      .send({
        firstName: 'Esther',
        lastName: 'Konan',
        email: email.toUpperCase(),
      })
      .expect(200);
    expect(updated.body.firstName).toBe('Esther');
    expect(updated.body.email).toBe(email);

    const session = await api()
      .post('/api/v1/auth/me/password')
      .set(bearer(token))
      .send({ newPassword: 'motdepasse-solide' })
      .expect(200);
    expect(session.body.accessToken).toBeDefined();

    // Connexion par e-mail désormais possible
    await api()
      .post('/api/v1/auth/login')
      .send({ email, password: 'motdepasse-solide' })
      .expect(200);
  });

  it('changer de mot de passe exige l’actuel et ferme les autres sessions', async () => {
    const email = `mdp-${Date.now()}@test.local`;
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'ancien-mot-de-passe',
        firstName: 'A',
        lastName: 'B',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    const { accessToken, refreshToken } = reg.body;

    await api()
      .post('/api/v1/auth/me/password')
      .set(bearer(accessToken))
      .send({ newPassword: 'nouveau-mot-de-passe' })
      .expect(401);
    await api()
      .post('/api/v1/auth/me/password')
      .set(bearer(accessToken))
      .send({ currentPassword: 'faux', newPassword: 'nouveau-mot-de-passe' })
      .expect(401);
    await api()
      .post('/api/v1/auth/me/password')
      .set(bearer(accessToken))
      .send({
        currentPassword: 'ancien-mot-de-passe',
        newPassword: 'nouveau-mot-de-passe',
      })
      .expect(200);

    // L'ancienne session ne se renouvelle plus
    await api().post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
    await api()
      .post('/api/v1/auth/login')
      .send({ email, password: 'ancien-mot-de-passe' })
      .expect(401);
    await api()
      .post('/api/v1/auth/login')
      .send({ email, password: 'nouveau-mot-de-passe' })
      .expect(200);
  });

  it('refuse un e-mail déjà utilisé', async () => {
    const email = `pris-${Date.now()}@test.local`;
    await api()
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'motdepasse-solide',
        firstName: 'A',
        lastName: 'B',
      })
      .expect(201);
    const token = await loginWithOtp(app, randomCiPhone());
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(token))
      .send({ email })
      .expect(409);
  });

  it('ajoute un numéro confirmé par code, puis connexion par téléphone', async () => {
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `tel-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'A',
        lastName: 'B',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    const token = reg.body.accessToken;
    const phone = randomCiPhone();

    const sent = await api()
      .post('/api/v1/auth/me/phone/request')
      .set(bearer(token))
      .send({ country: 'CI', phone })
      .expect(200);
    expect(sent.body.phone).toBe(`+225${phone}`);

    await api()
      .post('/api/v1/auth/me/phone/verify')
      .set(bearer(token))
      .send({ country: 'CI', phone, code: '0000' })
      .expect(401);
    await api()
      .post('/api/v1/auth/me/phone/verify')
      .set(bearer(token))
      .send({ country: 'CI', phone, code: '2604' })
      .expect(200);

    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(me.body.phone).toBe(`+225${phone}`);
    expect(me.body.country.iso2).toBe('CI');

    // Le même compte se connecte maintenant par téléphone
    const byPhone = await loginWithOtp(app, phone);
    const me2 = await api()
      .get('/api/v1/auth/me')
      .set(bearer(byPhone))
      .expect(200);
    expect(me2.body.id).toBe(me.body.id);
  });

  it('refuse un numéro appartenant à un autre compte', async () => {
    const taken = randomCiPhone();
    await loginWithOtp(app, taken);
    const token = await loginWithOtp(app, randomCiPhone());
    await api()
      .post('/api/v1/auth/me/phone/request')
      .set(bearer(token))
      .send({ country: 'CI', phone: taken })
      .expect(409);
  });
});

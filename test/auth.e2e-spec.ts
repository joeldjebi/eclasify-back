import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { createTestApp, randomCiPhone } from './helpers';

describe('Authentification (e2e)', () => {
  let app: INestApplication<App>;
  const phone = randomCiPhone();

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());

  it('refuse un pays inconnu ou inactif', () =>
    api()
      .post('/api/v1/auth/otp/request')
      .send({ country: 'XX', phone: '0600000000' })
      .expect(400));

  it('refuse un numéro de mauvaise longueur', () =>
    api()
      .post('/api/v1/auth/otp/request')
      .send({ country: 'CI', phone: '070000' })
      .expect(400));

  it('demande un OTP et normalise le numéro', async () => {
    const res = await api()
      .post('/api/v1/auth/otp/request')
      .send({ country: 'CI', phone })
      .expect(200);
    expect(res.body.phone).toBe(`+225${phone}`);
  });

  it('refuse un mauvais code', () =>
    api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone, code: '0000' })
      .expect(401));

  it('connecte le fidèle avec le code universel, crée son compte, renouvelle la session', async () => {
    const login = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone, code: '2604' })
      .expect(200);
    const { accessToken, refreshToken } = login.body;
    expect(accessToken).toBeDefined();
    expect(refreshToken).toBeDefined();

    const me = await api()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(me.body.phone).toBe(`+225${phone}`);
    expect(me.body.country.iso2).toBe('CI');
    expect(me.body.isSuperAdmin).toBe(false);

    const refreshed = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(200);
    expect(refreshed.body.refreshToken).not.toBe(refreshToken);

    // L'ancien refresh token est révoqué
    await api().post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);

    // Déconnexion : le nouveau refresh token ne fonctionne plus
    await api()
      .post('/api/v1/auth/logout')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(204);
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(401);
  });

  it('exige un jeton sur les routes protégées', () =>
    api().get('/api/v1/auth/me').expect(401));

  it('connecte le Super Admin par e-mail', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({
        email: process.env.SUPER_ADMIN_EMAIL,
        password: process.env.SUPER_ADMIN_PASSWORD,
      })
      .expect(200);
    const me = await api()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
    expect(me.body.isSuperAdmin).toBe(true);
  });

  it('refuse un mauvais mot de passe', () =>
    api()
      .post('/api/v1/auth/login')
      .send({
        email: process.env.SUPER_ADMIN_EMAIL,
        password: 'mauvais-mot-de-passe',
      })
      .expect(401));
});

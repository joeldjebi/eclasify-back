import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, randomCiPhone } from './helpers';

// Pays fictif créé puis supprimé par le test
const TEST_ISO2 = 'ZZ';

describe('Pays (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let adminToken: string;
  let userToken: string;

  const api = () => request(app.getHttpServer());

  const cleanup = async () => {
    await prisma.countryPaymentMethod.deleteMany({
      where: { country: { iso2: TEST_ISO2 } },
    });
    await prisma.country.deleteMany({ where: { iso2: TEST_ISO2 } });
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await cleanup();

    const admin = await api().post('/api/v1/auth/login').send({
      email: process.env.SUPER_ADMIN_EMAIL,
      password: process.env.SUPER_ADMIN_PASSWORD,
    });
    adminToken = admin.body.accessToken;

    const user = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone: randomCiPhone(), code: '2604' });
    userToken = user.body.accessToken;
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('liste publiquement les pays actifs avec leurs moyens de paiement', async () => {
    const res = await api().get('/api/v1/countries').expect(200);
    const ci = res.body.find((c: { iso2: string }) => c.iso2 === 'CI');
    expect(ci.currencyCode).toBe('XOF');
    expect(ci.paymentMethods).toHaveLength(5);
    expect(ci.isActive).toBeUndefined();
  });

  it('réserve la gestion des pays au Super Admin', async () => {
    await api().get('/api/v1/admin/countries').expect(401);
    await api()
      .get('/api/v1/admin/countries')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(403);
  });

  it('crée un pays inactif, invisible du public, puis l’active', async () => {
    const auth = { Authorization: `Bearer ${adminToken}` };
    const created = await api()
      .post('/api/v1/admin/countries')
      .set(auth)
      .send({
        iso2: TEST_ISO2,
        iso3: 'ZZZ',
        name: 'Pays de test',
        phoneCode: '+999',
        phoneLength: 9,
        currencyCode: 'XOF',
        currencySymbol: 'FCFA',
        currencyDecimals: 0,
        timezone: 'Africa/Dakar',
        defaultLocale: 'fr',
        suggestedAmounts: [500, 1000],
        minAmount: 100,
        maxAmount: 500000,
      })
      .expect(201);
    expect(created.body.isActive).toBe(false);

    await api().get(`/api/v1/countries/${TEST_ISO2}`).expect(404);

    await api()
      .patch(`/api/v1/admin/countries/${created.body.id}`)
      .set(auth)
      .send({ isActive: true })
      .expect(200);

    await api()
      .post(`/api/v1/admin/countries/${created.body.id}/payment-methods`)
      .set(auth)
      .send({ code: 'WAVE', name: 'Wave', type: 'MOBILE_MONEY' })
      .expect(201);

    const pub = await api().get(`/api/v1/countries/${TEST_ISO2}`).expect(200);
    expect(pub.body.paymentMethods).toEqual([
      { code: 'WAVE', name: 'Wave', type: 'MOBILE_MONEY' },
    ]);

    // Doublon de moyen de paiement → 409
    await api()
      .post(`/api/v1/admin/countries/${created.body.id}/payment-methods`)
      .set(auth)
      .send({ code: 'WAVE', name: 'Wave', type: 'MOBILE_MONEY' })
      .expect(409);

    // Action tracée dans le journal
    const logs = await prisma.auditLog.count({
      where: { entityType: 'country', entityId: created.body.id },
    });
    expect(logs).toBe(2);
  });

  it('valide les règles métier', async () => {
    const auth = { Authorization: `Bearer ${adminToken}` };
    await api()
      .post('/api/v1/admin/countries')
      .set(auth)
      .send({
        iso2: 'ZY',
        iso3: 'ZZY',
        name: 'Pays invalide',
        phoneCode: '+998',
        phoneLength: 9,
        currencyCode: 'XOF',
        currencySymbol: 'FCFA',
        currencyDecimals: 0,
        timezone: 'Mars/Olympus',
        defaultLocale: 'fr',
        suggestedAmounts: [500],
        minAmount: 100,
        maxAmount: 500000,
      })
      .expect(400);

    await api()
      .post('/api/v1/admin/countries')
      .set(auth)
      .send({ iso2: 'zz', name: 'x' })
      .expect(400);
  });
});

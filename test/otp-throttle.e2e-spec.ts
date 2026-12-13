import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, randomCiPhone } from './helpers';

/** Limites des demandes de code SMS : par numéro (délai, plafond horaire) et par adresse IP. */
describe('Limites des codes SMS (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const ask = (phone: string) =>
    api()
      .post('/api/v1/auth/otp/request')
      // Trafic venant d'Internet : Apache ajoute toujours X-Forwarded-For
      .set('X-Forwarded-For', '203.0.113.7')
      .send({ country: 'CI', phone });

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('un code par minute et par numéro, avec le délai restant', async () => {
    const phone = randomCiPhone();
    const first = await ask(phone).expect(200);
    expect(first.body.retryAfterSec).toBe(60);
    expect(first.body.codeLength).toBe(4);
    const second = await ask(phone).expect(429);
    expect(second.body.message).toMatch(/Patientez \d+ s/);
    expect(second.body.retryAfterSec).toBeGreaterThan(0);
    expect(second.body.retryAfterSec).toBeLessThanOrEqual(60);
  });

  it('5 codes par heure et par numéro', async () => {
    const phone = randomCiPhone();
    const prisma = app.get(PrismaService);
    // 5 codes déjà envoyés dans l'heure (le dernier il y a 2 minutes)
    await prisma.otpCode.createMany({
      data: [50, 40, 30, 20, 2].map((min) => ({
        phone: `+225${phone}`,
        codeHash: 'x',
        expiresAt: new Date(),
        createdAt: new Date(Date.now() - min * 60_000),
      })),
    });
    const res = await ask(phone).expect(429);
    expect(res.body.message).toMatch(/plusieurs codes d’affilée/);
    // Le plus ancien sort de la fenêtre dans ~10 minutes
    expect(res.body.retryAfterSec).toBeGreaterThan(9 * 60);
    expect(res.body.retryAfterSec).toBeLessThanOrEqual(10 * 60);
  });

  it('20 demandes par heure et par adresse IP', async () => {
    // 3 demandes déjà faites dans ce fichier
    for (let i = 0; i < 17; i++) await ask(randomCiPhone()).expect(200);
    const res = await ask(randomCiPhone()).expect(429);
    expect(res.body.message).toMatch(/Patientez quelques secondes/);
  });
});

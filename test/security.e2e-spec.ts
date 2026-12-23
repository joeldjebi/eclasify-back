import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { createTestApp } from './helpers';

describe('Sécurité HTTP (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('autorise le back-office (origine listée)', async () => {
    const res = await api()
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173')
      .expect(200);
    expect(res.headers['access-control-allow-origin']).toBe(
      'http://localhost:5173',
    );
  });

  it('refuse un site inconnu (pas d’en-tête CORS)', async () => {
    const res = await api()
      .get('/api/v1/health')
      .set('Origin', 'https://site-malveillant.example')
      .expect(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();

    const preflight = await api()
      .options('/api/v1/auth/login')
      .set('Origin', 'https://site-malveillant.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('ajoute les en-têtes de sécurité', async () => {
    const res = await api().get('/api/v1/health').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('compresse les réponses JSON volumineuses (gzip), pas les petites', async () => {
    const big = await api()
      .get('/api/v1/countries')
      .set('Accept-Encoding', 'gzip')
      .expect(200);
    expect(big.headers['content-encoding']).toBe('gzip');
    expect(Array.isArray(big.body) || typeof big.body === 'object').toBe(true);

    const small = await api()
      .get('/api/v1/health')
      .set('Accept-Encoding', 'gzip')
      .expect(200);
    expect(small.headers['content-encoding']).toBeUndefined();
  });

  it('donne un identifiant à chaque requête et reprend un identifiant sûr', async () => {
    const generated = await api().get('/api/v1/countries').expect(200);
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

    const kept = await api()
      .get('/api/v1/countries')
      .set('X-Request-Id', 'mobile-1234abcd')
      .expect(200);
    expect(kept.headers['x-request-id']).toBe('mobile-1234abcd');

    // Un identifiant douteux est remplacé
    const replaced = await api()
      .get('/api/v1/countries')
      .set('X-Request-Id', '<script>alert(1)</script>')
      .expect(200);
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

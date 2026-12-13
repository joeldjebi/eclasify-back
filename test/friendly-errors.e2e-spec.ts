import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { createTestApp } from './helpers';

// Règle d'Eclesify : des messages rassurants, jamais de détail technique
describe('Messages d’erreur (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const ENGLISH =
    /\b(must|should|Cannot|Error|Exception|Unauthorized|Not Found)\b/;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('validation : phrases françaises par champ, code stable, identifiant de requête', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'pas-un-email', password: 'court' })
      .expect(400);
    expect(typeof res.body.message).toBe('string');
    expect(res.body.message).not.toMatch(ENGLISH);
    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    expect(res.body.fields.email).toMatch(/adresse e-mail/);
    expect(res.body.fields.password).toBe(
      'Le mot de passe est un peu court (8 caractères minimum).',
    );
    expect(res.body.requestId).toEqual(res.headers['x-request-id']);
  });

  it('champ inattendu : pas de nom technique', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'a@b.ci', password: 'motdepasse', hack: 1 })
      .expect(400);
    expect(res.body.message).not.toMatch(/hack/);
  });

  it('route inconnue : 404 rassurant', async () => {
    const res = await api().get('/api/v1/nexiste-pas').expect(404);
    expect(res.body.message).not.toMatch(ENGLISH);
    expect(res.body.errorCode).toBe('NOT_FOUND');
  });

  it('sans session : 401 avec invitation à se connecter', async () => {
    const res = await api().get('/api/v1/auth/me').expect(401);
    expect(res.body.message).toMatch(/connectez-vous/);
    expect(res.body.errorCode).toBe('UNAUTHENTICATED');
  });

  it('JSON mal formé : 400 sans détail du parseur', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": ')
      .expect(400);
    expect(res.body.message).not.toMatch(/JSON|Unexpected|position/);
  });
});

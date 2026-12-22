import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

/**
 * Enseignement YouTube : publié sans fichier, lu avec le lecteur officiel intégré,
 * miniature YouTube en pochette, durée apprise du lecteur.
 */
describe('Enseignements YouTube (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  let pastor: string;
  let branchId: string;
  let teachingId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `youtube-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Paul',
        lastName: 'Lien',
      })
      .expect(201);
    pastor = reg.body.accessToken;
    await markVerifiedByToken(app, pastor);
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église YouTube ${Date.now()}` })
      .expect(201);
    branchId = org.body.mainBranchId;
    await api()
      .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
      .set(bearer(await loginSuperAdmin(app)))
      .send({ status: 'VERIFIED' })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuse un lien qui ne désigne pas une vidéo YouTube', async () => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({
        title: 'Lien de chaîne',
        youtubeUrl: 'https://www.youtube.com/@EgliseSourceDeVie',
      })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/YouTube/);
  });

  it('crée et publie un message YouTube sans fichier', async () => {
    const draft = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({
        title: 'La foi qui déplace',
        youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ?si=abc',
      })
      .expect(201);
    teachingId = draft.body.id;
    expect(draft.body.youtubeVideoId).toBe('dQw4w9WgXcQ');
    expect(draft.body.coverUrl).toBe(
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    );
    await api()
      .post(`/api/v1/teachings/${teachingId}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);
  });

  it('le catalogue le présente comme une vidéo YouTube, sans lien de lecture', async () => {
    const t = (
      await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(200)
    ).body;
    expect(t.mediaKind).toBe('VIDEO');
    expect(t.youtube).toEqual({
      videoId: 'dQw4w9WgXcQ',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(t.coverSource).toBe('video');
    expect(t.streamUrl ?? null).toBeNull();
    expect(t.hlsUrl ?? null).toBeNull();
    expect(t.durationSec).toBeNull();
  });

  it('retient la durée remontée par le lecteur à la première lecture', async () => {
    const listener = await loginWithOtp(app, randomCiPhone());
    await api()
      .put(`/api/v1/me/progress/${teachingId}`)
      .set(bearer(listener))
      .send({ positionSec: 30, durationSec: 1834 })
      .expect(200);
    // Une durée différente envoyée ensuite ne remplace pas la première
    await api()
      .put(`/api/v1/me/progress/${teachingId}`)
      .set(bearer(listener))
      .send({ positionSec: 60, durationSec: 99 })
      .expect(200);
    const row = await prisma.teaching.findUniqueOrThrow({
      where: { id: teachingId },
    });
    expect(row.externalDurationSec).toBe(1834);
    const t = (
      await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(200)
    ).body;
    expect(t.durationSec).toBe(1834);
  });

  it('remplacer la vidéo YouTube par un lien vide la retire', async () => {
    const res = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ youtubeUrl: null })
      .expect(200);
    expect(res.body.youtubeVideoId).toBeNull();
    // Plus de contenu : le message n'est plus visible dans le catalogue
    await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(404);
  });
});

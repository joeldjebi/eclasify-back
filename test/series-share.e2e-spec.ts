import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

/**
 * Partage d'une série ou d'un podcast : lien court /s/:code (page Open Graph et ouverture
 * dans l'app), compteur de partages de la série, sans effet sur les classements des messages.
 */
describe('Partage des séries (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const tag = `SerieShare${Date.now()}`;
  let pastor: string;
  let listener: string;
  let orgId: string;
  let seriesId: string;
  let podcastId: string;
  let draftSeriesId: string;
  let teachingId: string;
  const userIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    listener = await loginWithOtp(app, randomCiPhone());
    for (const token of [pastor, listener]) {
      const me = await api().get('/api/v1/auth/me').set(bearer(token));
      userIds.push(me.body.id as string);
    }
    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère` })
      .expect(201);
    orgId = created.body.id as string;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const branchId = (
      await api().get(`/api/v1/organizations/${orgId}`).set(bearer(pastor))
    ).body.mainBranchId as string;

    const series = await prisma.series.create({
      data: { branchId, title: `${tag} Série <b>` },
    });
    seriesId = series.id;
    podcastId = (
      await prisma.series.create({
        data: { branchId, title: `${tag} Podcast`, type: 'PODCAST' },
      })
    ).id;
    draftSeriesId = (
      await prisma.series.create({
        data: { branchId, title: `${tag} Brouillon`, isDraft: true },
      })
    ).id;
    for (let i = 0; i < 2; i++) {
      const media = await prisma.mediaFile.create({
        data: {
          organizationId: orgId,
          kind: 'AUDIO',
          originalPath: `test/${tag}/${i}.mp3`,
          streamPath: `test/${tag}/${i}.m4a`,
          mimeType: 'audio/mpeg',
          sizeBytes: 1000,
          durationSec: 60,
          status: 'READY',
        },
      });
      const t = await prisma.teaching.create({
        data: {
          branchId,
          preacherId: userIds[0],
          createdById: userIds[0],
          seriesId,
          episodeNumber: i + 1,
          title: `${tag} Épisode ${i + 1}`,
          bibleReferences: [],
          mediaId: media.id,
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - 60_000),
        },
      });
      teachingId = t.id;
    }
  });

  afterAll(async () => {
    // Nettoyage des données créées par ce test
    const org = { organizationId: orgId };
    await prisma.share.deleteMany({
      where: {
        OR: [{ seriesId: { in: [seriesId, podcastId] } }, { teachingId }],
      },
    });
    await prisma.teaching.deleteMany({ where: { branch: org } });
    await prisma.series.deleteMany({ where: { branch: org } });
    await prisma.mediaFile.deleteMany({ where: org });
    await app.close();
  });

  it('crée un lien de série avec deepLink et url courte', async () => {
    const res = await api()
      .post(`/api/v1/catalog/series/${seriesId}/shares`)
      .set(bearer(listener))
      .send({ channel: 'whatsapp' })
      .expect(201);
    expect(res.body).toMatchObject({
      seriesId,
      channel: 'WHATSAPP',
      deepLink: expect.stringMatching(new RegExp(`/series/${seriesId}$`)),
      url: expect.stringMatching(new RegExp(`/s/${res.body.code}$`)),
    });
  });

  it('refuse une série inconnue ou en préparation', async () => {
    await api()
      .post(`/api/v1/catalog/series/${draftSeriesId}/shares`)
      .send({})
      .expect(404);
    await api()
      .post(
        '/api/v1/catalog/series/00000000-0000-4000-8000-000000000000/shares',
      )
      .send({})
      .expect(404);
    await api().post('/api/v1/catalog/series/pas-un-uuid/shares').expect(400);
  });

  it('sert la page /s/:code avec titre, église, épisodes et image Open Graph', async () => {
    const { body } = await api()
      .post(`/api/v1/catalog/series/${seriesId}/shares`)
      .send({})
      .expect(201);
    const page = await api()
      .get(`/s/${body.code}`)
      .set('User-Agent', BROWSER_UA)
      .expect(200);
    expect(page.text).toContain(`${tag} Série &lt;b&gt;`);
    expect(page.text).not.toContain('Série <b>');
    expect(page.text).toContain(`${tag} Ministère`);
    expect(page.text).toContain('2 épisodes');
    expect(page.text).toContain('property="og:title"');
    expect(page.text).toContain(`/series/${seriesId}`);
    expect(page.text).toContain("Ouvrir la série dans l'app");
  });

  it('annonce un podcast comme tel', async () => {
    const { body } = await api()
      .post(`/api/v1/catalog/series/${podcastId}/shares`)
      .send({})
      .expect(201);
    const page = await api()
      .get(`/s/${body.code}`)
      .set('User-Agent', BROWSER_UA)
      .expect(200);
    expect(page.text).toContain("Ouvrir le podcast dans l'app");
    expect(page.text).toContain('0 épisode');
  });

  it("résout le lien pour l'app : seriesId et série", async () => {
    const { body } = await api()
      .post(`/api/v1/catalog/series/${seriesId}/shares`)
      .send({})
      .expect(201);
    const res = await api().get(`/api/v1/share/${body.code}`).expect(200);
    expect(res.body).toMatchObject({
      teachingId: null,
      seriesId,
      series: { id: seriesId },
    });
    expect(res.body.series.teachings).toHaveLength(2);
  });

  it('page 404 quand la série est retirée', async () => {
    const { body } = await api()
      .post(`/api/v1/catalog/series/${seriesId}/shares`)
      .send({})
      .expect(201);
    await prisma.series.update({
      where: { id: seriesId },
      data: { isDraft: true },
    });
    await api()
      .get(`/s/${body.code}`)
      .set('User-Agent', BROWSER_UA)
      .expect(404);
    await api().get(`/api/v1/share/${body.code}`).expect(404);
    await prisma.series.update({
      where: { id: seriesId },
      data: { isDraft: false },
    });
  });

  it('compte les partages de la série (hors équipe) sans toucher aux messages', async () => {
    // Le pasteur (équipe) partage : non compté
    await api()
      .post(`/api/v1/catalog/series/${seriesId}/shares`)
      .set(bearer(pastor))
      .send({})
      .expect(201);
    const detail = await api()
      .get(`/api/v1/catalog/series/${seriesId}`)
      .expect(200);
    // Seuls les liens de fidèles (connectés ou anonymes) comptent
    expect(detail.body.shareCount).toBe(
      await prisma.share.count({
        where: { seriesId, OR: [{ userId: null }, { userId: userIds[1] }] },
      }),
    );
    expect(detail.body.shareCount).toBeGreaterThanOrEqual(3);
    const teaching = await api()
      .get(`/api/v1/catalog/teachings/${teachingId}`)
      .expect(200);
    expect(teaching.body.shareCount).toBe(0);
  });

  it('garde le partage des messages intact', async () => {
    const res = await api()
      .post(`/api/v1/catalog/teachings/${teachingId}/shares`)
      .send({})
      .expect(201);
    expect(res.body.teachingId).toBe(teachingId);
    expect(res.body.deepLink).toMatch(new RegExp(`/t/${teachingId}$`));
    const resolved = await api()
      .get(`/api/v1/share/${res.body.code}`)
      .expect(200);
    expect(resolved.body).toMatchObject({ teachingId, seriesId: null });
  });
});

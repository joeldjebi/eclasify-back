import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { createTestApp, loginSuperAdmin, markVerifiedByToken } from './helpers';

/**
 * Films, documentaires et dramas : vidéo, mention d'âge et droits obligatoires, premier film
 * validé par le Super Admin, genre dans le catalogue, dramas en séries, affiche verticale.
 */
describe('Films, documentaires et dramas (e2e)', () => {
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  let admin: string;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-films-'));
  const posterFile = join(dir, 'affiche.jpg');

  /** Ministère vérifié avec un responsable connecté. */
  const ministry = async (label: string) => {
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `films-${label}-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Ruth',
        lastName: 'Cinéma',
      })
      .expect(201);
    const token = reg.body.accessToken as string;
    await markVerifiedByToken(app, token);
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(token))
      .send({ country: 'CI', name: `Église Films ${label} ${Date.now()}` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
      .set(bearer(admin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    return {
      token,
      orgId: org.body.id as string,
      branchId: org.body.mainBranchId as string,
    };
  };

  const film = (branchId: string, token: string, body: object) =>
    api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(token))
      .send({
        title: 'Le fils prodigue',
        youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ',
        ...body,
      });

  const publish = (id: string, token: string) =>
    api()
      .post(`/api/v1/teachings/${id}/publish`)
      .set(bearer(token))
      .send({});

  let m: Awaited<ReturnType<typeof ministry>>;
  let firstId: string;

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=1280x720',
      '-frames:v',
      '1',
      posterFile,
    ]);
    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    admin = await loginSuperAdmin(app);
    m = await ministry('a');
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('exige une vidéo, la mention d’âge et l’attestation des droits', async () => {
    const audio = await film(m.branchId, m.token, {
      genre: 'FILM',
      youtubeUrl: undefined,
    }).expect(201);
    expect(audio.body.genre).toBe('FILM');
    expect((await publish(audio.body.id, m.token)).status).toBe(400);

    const noAge = await film(m.branchId, m.token, {
      genre: 'FILM',
      rightsAttested: true,
    }).expect(201);
    const r1 = await publish(noAge.body.id, m.token).expect(400);
    expect(JSON.stringify(r1.body)).toMatch(/âge/);

    const noRights = await film(m.branchId, m.token, {
      genre: 'DOCUMENTARY',
      ageRating: 'ALL',
    }).expect(201);
    const r2 = await publish(noRights.body.id, m.token).expect(400);
    expect(JSON.stringify(r2.body)).toMatch(/droits/);
  });

  it('un message ordinaire ne peut pas se dire épisode de drama hors d’un drama', async () => {
    await film(m.branchId, m.token, { genre: 'DRAMA' }).expect(400);
  });

  it('premier film : publié mais invisible jusqu’à la validation du Super Admin', async () => {
    const upload = await api()
      .post(`/api/v1/branches/${m.branchId}/media`)
      .set(bearer(m.token))
      .field('kind', 'IMAGE')
      .attach('file', posterFile, { contentType: 'image/jpeg' })
      .expect(201);
    await processor.whenIdle();
    const created = await film(m.branchId, m.token, {
      genre: 'FILM',
      ageRating: 'AGE_12',
      rightsAttested: true,
      posterId: upload.body.id,
    }).expect(201);
    firstId = created.body.id;
    expect(created.body.rightsAttestedAt).toBeTruthy();
    expect(created.body.posterUrl).toBeTruthy();
    const published = await publish(firstId, m.token).expect(200);
    expect(published.body.status).toBe('PUBLISHED');
    expect(published.body.awaitingFilmReview).toBe(true);
    await api().get(`/api/v1/catalog/teachings/${firstId}`).expect(404);

    const queue = await api()
      .get('/api/v1/admin/teachings?filmReview=true&limit=100')
      .set(bearer(admin))
      .expect(200);
    const row = (
      queue.body.items as { id: string; hiddenReasons?: string[] }[]
    ).find((t) => t.id === firstId);
    expect(row).toBeDefined();
  });

  it('validation : le film devient visible, avec genre, âge et affiche', async () => {
    await api()
      .post(`/api/v1/admin/teachings/${firstId}/film-review/approve`)
      .set(bearer(admin))
      .expect(200);
    const t = (
      await api().get(`/api/v1/catalog/teachings/${firstId}`).expect(200)
    ).body;
    expect(t).toMatchObject({
      genre: 'FILM',
      ageRating: 'AGE_12',
      access: 'FREE',
      mediaKind: 'VIDEO',
    });
    expect(t.posterUrl).toBeTruthy();
    const list = await api()
      .get(`/api/v1/catalog/teachings?genre=FILM&organizationId=${m.orgId}`)
      .expect(200);
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(firstId);
    const messages = await api()
      .get(`/api/v1/catalog/teachings?genre=MESSAGE&organizationId=${m.orgId}`)
      .expect(200);
    expect(messages.body.items).toHaveLength(0);
  });

  it('films suivants du ministère : publiés directement', async () => {
    const next = await film(m.branchId, m.token, {
      genre: 'DOCUMENTARY',
      ageRating: 'ALL',
      rightsAttested: true,
    }).expect(201);
    const published = await publish(next.body.id, m.token).expect(200);
    expect(published.body.awaitingFilmReview).toBe(false);
    await api().get(`/api/v1/catalog/teachings/${next.body.id}`).expect(200);
  });

  it('drama : série DRAMA, épisodes au genre DRAMA, liste publique des dramas', async () => {
    const series = await api()
      .post(`/api/v1/branches/${m.branchId}/series`)
      .set(bearer(m.token))
      .send({ title: 'La maison de Booz', type: 'DRAMA', ageRating: 'ALL' })
      .expect(201);
    expect(series.body.type).toBe('DRAMA');
    const ep = await film(m.branchId, m.token, {
      title: 'Épisode 1',
      seriesId: series.body.id,
      episodeNumber: 1,
      ageRating: 'ALL',
      rightsAttested: true,
    }).expect(201);
    expect(ep.body.genre).toBe('DRAMA');
    await publish(ep.body.id, m.token).expect(200);
    const dramas = await api()
      .get(`/api/v1/catalog/series?type=DRAMA&organizationId=${m.orgId}`)
      .expect(200);
    expect(dramas.body.items).toHaveLength(1);
    expect(dramas.body.items[0]).toMatchObject({
      id: series.body.id,
      type: 'DRAMA',
      ageRating: 'ALL',
      episodeCount: 1,
    });
    // Sorti du drama : l'épisode redevient un message
    const moved = await api()
      .patch(`/api/v1/teachings/${ep.body.id}`)
      .set(bearer(m.token))
      .send({ seriesId: null })
      .expect(200);
    expect(moved.body.genre).toBe('MESSAGE');
  });

  it('refus : le film revient en brouillon avec le motif', async () => {
    const other = await ministry('b');
    const created = await film(other.branchId, other.token, {
      genre: 'FILM',
      ageRating: 'AGE_16',
      rightsAttested: true,
    }).expect(201);
    await publish(created.body.id, other.token).expect(200);
    await api()
      .post(`/api/v1/admin/teachings/${created.body.id}/film-review/reject`)
      .set(bearer(admin))
      .send({ note: 'Droits de diffusion non démontrés.' })
      .expect(200);
    const back = await api()
      .get(`/api/v1/teachings/${created.body.id}`)
      .set(bearer(other.token))
      .expect(200);
    expect(back.body).toMatchObject({
      status: 'DRAFT',
      awaitingFilmReview: false,
      reviewNote: 'Droits de diffusion non démontrés.',
    });
  });
});

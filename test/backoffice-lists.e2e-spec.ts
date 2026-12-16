import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MediaProcessorService } from '../src/media/media-processor.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

type Row = Record<string, unknown> & { id: string };
type Page = {
  items: Row[];
  total: number;
  page: number;
  limit: number;
  counts?: Record<string, number>;
};

/**
 * Listes du back-office : filtres, tri et pagination des enseignements, séries,
 * médiathèque, audience, journal d'activité et modération ; compatibilité des anciennes réponses.
 */
describe('Back-office : listes, filtres et nouvelles routes (e2e)', () => {
  const runTag = `l${Date.now().toString(36)}`;
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const dir = mkdtempSync(join(tmpdir(), 'eclesify-lists-'));
  const audioPath = join(dir, 'message.mp3');
  const fakeAudioPath = join(dir, 'faux.mp3');

  let pastor: string; // ORG_ADMIN
  let preacher: string;
  let outsider: string;
  let superAdmin: string;
  let preacherUserId: string;
  let orgId: string;
  let mainBranchId: string;
  let branchId: string;
  let audioId: string;
  let spareAudioId: string;
  let failedId: string;
  let seriesId: string;
  const teachingIds: string[] = [];

  const upload = (token: string, path: string) =>
    api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(token))
      .field('kind', 'AUDIO')
      .attach('file', path, { contentType: 'audio/mpeg' });

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=2',
      audioPath,
    ]);
    writeFileSync(fakeAudioPath, 'pas un audio');

    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-listes-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Jean',
        lastName: 'Listes',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;

    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église des Listes ${runTag}` })
      .expect(201);
    orgId = org.body.id;
    mainBranchId = (
      await api().get(`/api/v1/organizations/${orgId}`).set(bearer(pastor))
    ).body.mainBranchId;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);

    branchId = (
      await api()
        .post(`/api/v1/organizations/${orgId}/branches`)
        .set(bearer(pastor))
        .send({ name: 'Yopougon' })
        .expect(201)
    ).body.id;

    const phone = randomCiPhone();
    preacherUserId = (
      await api()
        .post(`/api/v1/branches/${branchId}/members`)
        .set(bearer(pastor))
        .send({
          country: 'CI',
          phone,
          role: 'PREACHER',
          firstName: 'Paul',
          lastName: 'Filtre',
        })
        .expect(201)
    ).body.user.id;
    preacher = await loginWithOtp(app, phone);

    audioId = (await upload(preacher, audioPath).expect(201)).body.id;
    spareAudioId = (await upload(preacher, audioPath).expect(201)).body.id;
    failedId = (await upload(preacher, fakeAudioPath).expect(201)).body.id;
    await processor.whenIdle();

    seriesId = (
      await api()
        .post(`/api/v1/branches/${branchId}/series`)
        .set(bearer(pastor))
        .send({ title: `Série ${runTag}`, type: 'SERIES' })
        .expect(201)
    ).body.id;

    // Trois enseignements : un publié (série), un programmé (série), un brouillon sans fichier
    const create = async (body: Record<string, unknown>) =>
      (
        await api()
          .post(`/api/v1/branches/${branchId}/teachings`)
          .set(bearer(preacher))
          .send(body)
          .expect(201)
      ).body.id as string;
    teachingIds.push(
      await create({
        title: `Alpha la grâce ${runTag}`,
        mediaId: audioId,
        seriesId,
        episodeNumber: 1,
      }),
      await create({
        title: `Bêta la foi ${runTag}`,
        mediaId: audioId,
        seriesId,
        episodeNumber: 2,
      }),
      await create({ title: `Gamma brouillon ${runTag}` }),
    );
    await api()
      .post(`/api/v1/teachings/${teachingIds[0]}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);
    await api()
      .post(`/api/v1/teachings/${teachingIds[1]}/publish`)
      .set(bearer(pastor))
      .send({ scheduledAt: new Date(Date.now() + 7 * 86_400_000) })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('Enseignements', () => {
    it('garde la réponse de la liste par branche et ajoute les effectifs', async () => {
      const res = await api()
        .get(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(preacher))
        .expect(200);
      const body = res.body as Page;
      expect(body.total).toBe(3);
      expect(body.page).toBe(1);
      expect(body.limit).toBe(20);
      expect(body.counts).toEqual({
        ALL: 3,
        DRAFT: 1,
        PENDING_APPROVAL: 0,
        PUBLISHED: 1,
        SCHEDULED: 1,
        ARCHIVED: 0,
      });
    });

    it('distingue publiés et programmés', async () => {
      const visible = await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ status: 'PUBLISHED', scheduled: 'false' })
        .set(bearer(pastor))
        .expect(200);
      expect((visible.body as Page).items.map((t) => t.id)).toEqual([
        teachingIds[0],
      ]);
      const scheduled = await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ scheduled: 'true' })
        .set(bearer(pastor))
        .expect(200);
      expect((scheduled.body as Page).items.map((t) => t.id)).toEqual([
        teachingIds[1],
      ]);
    });

    it('filtre par recherche, série, prédicateur, média et branche', async () => {
      const get = (query: Record<string, string>) =>
        api()
          .get(`/api/v1/organizations/${orgId}/teachings`)
          .query(query)
          .set(bearer(pastor))
          .expect(200)
          .then((r) => (r.body as Page).items.map((t) => t.id));

      expect(await get({ search: `grâce ${runTag}` })).toEqual([
        teachingIds[0],
      ]);
      expect(
        await get({ seriesId, sort: 'episodeNumber', order: 'asc' }),
      ).toEqual([teachingIds[0], teachingIds[1]]);
      expect(await get({ noSeries: 'true' })).toEqual([teachingIds[2]]);
      expect(await get({ kind: 'NONE' })).toEqual([teachingIds[2]]);
      expect((await get({ kind: 'AUDIO' })).length).toBe(2);
      expect((await get({ preacherId: preacherUserId })).length).toBe(3);
      expect(await get({ branchId: mainBranchId })).toEqual([]);
      expect(
        (await get({ branchId: mainBranchId, includeDescendants: 'true' }))
          .length,
      ).toBe(3);
      expect(await get({ sort: 'title', order: 'desc' })).toEqual([
        teachingIds[2],
        teachingIds[1],
        teachingIds[0],
      ]);
    });

    it('pagine et refuse les paramètres invalides', async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ limit: 2, page: 2, sort: 'title' })
        .set(bearer(pastor))
        .expect(200);
      expect((res.body as Page).items.map((t) => t.id)).toEqual([
        teachingIds[2],
      ]);
      expect((res.body as Page).total).toBe(3);
      await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ sort: 'password' })
        .set(bearer(pastor))
        .expect(400);
      await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ kind: 'IMAGE' })
        .set(bearer(pastor))
        .expect(400);
    });

    it('refuse la liste de l’organisation à un inconnu', async () => {
      await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .set(bearer(outsider))
        .expect(403);
      // Le prédicateur de Yopougon ne peut pas viser l'église mère
      await api()
        .get(`/api/v1/organizations/${orgId}/teachings`)
        .query({ branchId: mainBranchId })
        .set(bearer(preacher))
        .expect(403);
    });
  });

  describe('Séries', () => {
    it('filtre et trie la liste des séries (toujours un tableau)', async () => {
      const res = await api()
        .get(`/api/v1/branches/${branchId}/series`)
        .query({ search: runTag, type: 'SERIES', sort: 'teachings' })
        .set(bearer(preacher))
        .expect(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect((res.body as Row[]).map((s) => s.id)).toEqual([seriesId]);
      const none = await api()
        .get(`/api/v1/branches/${branchId}/series`)
        .query({ type: 'PODCAST' })
        .set(bearer(preacher))
        .expect(200);
      expect(none.body).toEqual([]);
    });

    it('réordonne les épisodes (responsable seulement, liste complète)', async () => {
      await api()
        .patch(`/api/v1/series/${seriesId}/episodes`)
        .set(bearer(preacher))
        .send({ teachingIds: [teachingIds[1], teachingIds[0]] })
        .expect(403);
      await api()
        .patch(`/api/v1/series/${seriesId}/episodes`)
        .set(bearer(pastor))
        .send({ teachingIds: [teachingIds[1]] })
        .expect(400);
      await api()
        .patch(`/api/v1/series/${seriesId}/episodes`)
        .set(bearer(pastor))
        .send({ teachingIds: [teachingIds[1], teachingIds[0]] })
        .expect(200);
      const res = await api()
        .get(`/api/v1/branches/${branchId}/teachings`)
        .query({ seriesId, sort: 'episodeNumber' })
        .set(bearer(pastor))
        .expect(200);
      expect(
        (res.body as Page).items.map((t) => [t.id, t.episodeNumber]),
      ).toEqual([
        [teachingIds[1], 1],
        [teachingIds[0], 2],
      ]);
    });

    it('ne supprime qu’une série vide', async () => {
      await api()
        .delete(`/api/v1/series/${seriesId}`)
        .set(bearer(pastor))
        .expect(400);
      const empty = await api()
        .post(`/api/v1/branches/${branchId}/series`)
        .set(bearer(pastor))
        .send({ title: 'Série vide', type: 'PODCAST' })
        .expect(201);
      await api()
        .delete(`/api/v1/series/${empty.body.id}`)
        .set(bearer(preacher))
        .expect(403);
      await api()
        .delete(`/api/v1/series/${empty.body.id}`)
        .set(bearer(pastor))
        .expect(204);
    });
  });

  describe('Médiathèque', () => {
    it('liste les fichiers avec leur utilisation et leurs effectifs', async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/media`)
        .set(bearer(pastor))
        .expect(200);
      const body = res.body as Page & { totalBytes: number };
      expect(body.total).toBe(3);
      expect(body.counts).toMatchObject({ ALL: 3, READY: 2, FAILED: 1 });
      expect(body.totalBytes).toBeGreaterThan(0);
      const used = body.items.find((m) => m.id === audioId) as Row & {
        inUse: boolean;
        usage: { teachings: Row[] };
      };
      expect(used.inUse).toBe(true);
      expect(used.usage.teachings).toHaveLength(2);

      const unused = await api()
        .get(`/api/v1/organizations/${orgId}/media`)
        .query({ inUse: 'false', status: 'READY' })
        .set(bearer(pastor))
        .expect(200);
      expect((unused.body as Page).items.map((m) => m.id)).toEqual([
        spareAudioId,
      ]);
      await api()
        .get(`/api/v1/organizations/${orgId}/media`)
        .set(bearer(outsider))
        .expect(403);
    });

    it('relance un traitement en échec', async () => {
      await api()
        .post(`/api/v1/media/${audioId}/retry`)
        .set(bearer(pastor))
        .expect(400);
      await api()
        .post(`/api/v1/media/${failedId}/retry`)
        .set(bearer(outsider))
        .expect(403);
      const res = await api()
        .post(`/api/v1/media/${failedId}/retry`)
        .set(bearer(preacher))
        .expect(200);
      expect(res.body.status).toBe('PROCESSING');
      await processor.whenIdle();
      const after = await api()
        .get(`/api/v1/media/${failedId}`)
        .set(bearer(preacher))
        .expect(200);
      expect(after.body.status).toBe('FAILED');
    });

    it('ne supprime qu’un fichier inutilisé', async () => {
      await api()
        .delete(`/api/v1/media/${audioId}`)
        .set(bearer(pastor))
        .expect(400);
      await api()
        .delete(`/api/v1/media/${spareAudioId}`)
        .set(bearer(pastor))
        .expect(204);
      await api()
        .get(`/api/v1/media/${spareAudioId}`)
        .set(bearer(pastor))
        .expect(404);
    });
  });

  describe('Audience', () => {
    it('renvoie un tableau trié des enseignements publiés', async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/audience`)
        .query({ days: 7, sort: 'title', order: 'asc' })
        .set(bearer(preacher))
        .expect(200);
      const body = res.body as Page & { days: number; totals: unknown };
      expect(body.days).toBe(7);
      expect(body.items.map((t) => t.id)).toEqual([
        teachingIds[0],
        teachingIds[1],
      ]);
      expect(body.items[0].stats).toMatchObject({
        uniqueListeners: 0,
        likes: 0,
        completionRate: null,
      });
      expect(body.totals).toBeDefined();
      await api()
        .get(`/api/v1/organizations/${orgId}/audience`)
        .query({ days: 14 })
        .set(bearer(preacher))
        .expect(400);
      await api()
        .get(`/api/v1/organizations/${orgId}/audience`)
        .set(bearer(outsider))
        .expect(403);
    });
  });

  describe('Journal d’activité', () => {
    it('est réservé à l’administrateur et filtrable', async () => {
      await api()
        .get(`/api/v1/organizations/${orgId}/audit-logs`)
        .set(bearer(preacher))
        .expect(403);
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/audit-logs`)
        .set(bearer(pastor))
        .expect(200);
      const body = res.body as Page;
      const actions = body.items.map((r) => r.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'teaching.create',
          'teaching.publish',
          'series.reorder',
          'media.delete',
          'branch_role.create',
        ]),
      );
      const teachingsOnly = await api()
        .get(`/api/v1/organizations/${orgId}/audit-logs`)
        .query({ action: 'teaching', limit: 2 })
        .set(bearer(pastor))
        .expect(200);
      const page = teachingsOnly.body as Page;
      expect(page.items).toHaveLength(2);
      expect(page.total).toBeGreaterThanOrEqual(5);
      expect(
        page.items.every((r) => String(r.action).startsWith('teaching.')),
      ).toBe(true);
      expect(page.items[0].entityLabel).toContain(runTag);
    });
  });

  describe('Modération et Super Admin', () => {
    it('accepte la recherche et la branche dans la modération', async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/comments`)
        .query({ status: 'VISIBLE', search: 'amen', branchId })
        .set(bearer(pastor))
        .expect(200);
      expect((res.body as Page).total).toBe(0);
    });

    it('trie les ministères par nom', async () => {
      const res = await api()
        .get('/api/v1/admin/organizations')
        .query({ search: runTag, sort: 'name', order: 'asc' })
        .set(bearer(superAdmin))
        .expect(200);
      expect((res.body as Page).items.map((o) => o.id)).toEqual([orgId]);
      await api()
        .get('/api/v1/admin/organizations')
        .query({ sort: 'phone' })
        .set(bearer(superAdmin))
        .expect(400);
    });
  });
});

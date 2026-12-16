import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

interface DraftEpisode {
  id: string;
  key: string | null;
  title: string;
  episodeNumber: number;
  preacherId: string;
  scheduledAt: string | null;
  themeIds: string[];
  media: { id: string; previewUrl: string; originalName: string };
}

/**
 * Scénario : un pasteur prépare une série de plusieurs épisodes. Le brouillon est enregistré
 * sur le serveur à chaque étape (sans doublon), repris plus tard, puis envoyé d'un coup.
 * Tant qu'il n'est pas envoyé, rien n'apparaît dans l'app.
 */
describe('Envoi groupé d’une série : brouillon serveur et envoi final (e2e)', () => {
  const runTag = `sd${Date.now().toString(36)}`;
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const dir = mkdtempSync(join(tmpdir(), 'eclesify-batch-'));
  const audio = (n: number) => join(dir, `0${n}-episode.mp3`);

  let pastor: string; // ORG_ADMIN
  let pastorUserId: string;
  let preacher: string;
  let preacherUserId: string;
  let outsider: string;
  let superAdmin: string;
  let orgId: string;
  let orgSlug: string;
  let branchId: string;
  const mediaIds: string[] = [];
  let seriesId: string;
  let episodes: DraftEpisode[] = [];

  const uploadAudio = async (token: string, n: number) => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(token))
      .field('kind', 'AUDIO')
      .attach('file', audio(n), { contentType: 'audio/mpeg' })
      .expect(201);
    return res.body.id as string;
  };
  const saveDraft = (token: string, id: string, body: object) =>
    api().put(`/api/v1/series/${id}/draft`).set(bearer(token)).send(body);
  const draftTeachings = (id: string) =>
    prisma.teaching.count({ where: { seriesId: id } });

  beforeAll(async () => {
    for (let n = 1; n <= 5; n++) {
      execFileSync('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${300 + n * 50}:duration=2`,
        audio(n),
      ]);
    }
    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-${runTag}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Jean',
        lastName: 'Kouassi',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    pastorUserId = (await api().get('/api/v1/auth/me').set(bearer(pastor))).body
      .id;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église Lot ${runTag}` })
      .expect(201);
    orgId = org.body.id;
    orgSlug = org.body.slug;
    const branch = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Yopougon' })
      .expect(201);
    branchId = branch.body.id;

    const phone = randomCiPhone();
    const member = await api()
      .post(`/api/v1/branches/${branchId}/members`)
      .set(bearer(pastor))
      .send({
        country: 'CI',
        phone,
        role: 'PREACHER',
        firstName: 'Ruth',
        lastName: 'Aka',
      })
      .expect(201);
    preacherUserId = member.body.user.id;
    preacher = await loginWithOtp(app, phone);

    for (let n = 1; n <= 4; n++) mediaIds.push(await uploadAudio(pastor, n));
  });

  afterAll(async () => {
    await processor.whenIdle();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée une série en brouillon, introuvable dans l’app', async () => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(pastor))
      .send({
        title: `Marcher par la foi ${runTag}`,
        type: 'PODCAST',
        draft: true,
      })
      .expect(201);
    seriesId = res.body.id;
    expect(res.body.isDraft).toBe(true);
    await api().get(`/api/v1/catalog/series/${seriesId}`).expect(404);

    // Aucun brouillon d'épisodes pour l'instant
    const none = await api()
      .get(`/api/v1/series/${seriesId}/draft`)
      .set(bearer(pastor))
      .expect(200);
    expect(none.body).toEqual({ draft: null });
  });

  it('enregistre les épisodes en brouillon (étape 2), avec numéros et repères', async () => {
    const res = await saveDraft(pastor, seriesId, {
      defaults: { preacherId: pastorUserId },
      episodes: [
        { key: 'a', title: 'Episode 1', mediaId: mediaIds[0] },
        { key: 'b', title: 'Episode 2', mediaId: mediaIds[1] },
      ],
    }).expect(200);
    episodes = res.body.episodes;
    expect(episodes).toHaveLength(2);
    expect(episodes.map((e) => e.key)).toEqual(['a', 'b']);
    expect(episodes.map((e) => e.episodeNumber)).toEqual([1, 2]);
    expect(episodes[0].preacherId).toBe(pastorUserId);
    expect(episodes[0].media.previewUrl).toBeTruthy();
    expect(res.body.createdSeries).toBe(true);
    expect(await draftTeachings(seriesId)).toBe(2);
  });

  it('met à jour les mêmes épisodes à chaque enregistrement, sans doublon', async () => {
    const [a, b] = episodes;
    // Même contenu renvoyé deux fois : rien ne change
    for (let i = 0; i < 2; i++) {
      await saveDraft(pastor, seriesId, {
        episodes: [
          { id: a.id, key: 'a', title: 'Episode 1', mediaId: mediaIds[0] },
          { id: b.id, key: 'b', title: 'Episode 2', mediaId: mediaIds[1] },
        ],
      }).expect(200);
    }
    expect(await draftTeachings(seriesId)).toBe(2);

    // Ajout d'un 3e épisode (fin d'envoi), réordonnancement et nouveau titre
    const res = await saveDraft(pastor, seriesId, {
      plan: {
        mode: 'SCHEDULE',
        rhythm: 'WEEKLY',
        startDate: '2030-01-05',
        time: '08:00',
      },
      episodes: [
        { id: b.id, key: 'b', title: 'La foi qui agit', mediaId: mediaIds[1] },
        { id: a.id, key: 'a', title: 'Episode 1', mediaId: mediaIds[0] },
        { key: 'c', title: 'Episode 3', mediaId: mediaIds[2] },
      ],
    }).expect(200);
    episodes = res.body.episodes;
    expect(episodes.map((e) => e.id).slice(0, 2)).toEqual([b.id, a.id]);
    expect(episodes.map((e) => e.episodeNumber)).toEqual([1, 2, 3]);
    expect(episodes[0].title).toBe('La foi qui agit');
    expect(await draftTeachings(seriesId)).toBe(3);

    // Retrait d'un épisode par l'utilisateur
    const removed = await saveDraft(pastor, seriesId, {
      episodes: episodes
        .filter((e) => e.key !== 'c')
        .map((e) => ({
          id: e.id,
          key: e.key,
          title: e.title,
          mediaId: e.media.id,
        })),
    }).expect(200);
    episodes = removed.body.episodes;
    expect(episodes).toHaveLength(2);
    expect(await draftTeachings(seriesId)).toBe(2);
    // Le plan enregistré n'est pas effacé par un enregistrement qui ne le renvoie pas
    expect(removed.body.plan).toMatchObject({
      mode: 'SCHEDULE',
      rhythm: 'WEEKLY',
    });
  });

  it('refuse un identifiant inconnu, un fichier en double et un intrus', async () => {
    await saveDraft(pastor, seriesId, {
      episodes: [
        {
          id: '00000000-0000-4000-8000-000000000000',
          title: 'Fantôme',
          mediaId: mediaIds[3],
        },
      ],
    }).expect(409);
    await saveDraft(pastor, seriesId, {
      episodes: [
        { title: 'Un', mediaId: mediaIds[3] },
        { title: 'Deux', mediaId: mediaIds[3] },
      ],
    }).expect(400);
    await saveDraft(outsider, seriesId, { episodes: [] }).expect(403);
    await api()
      .get(`/api/v1/series/${seriesId}/draft`)
      .set(bearer(outsider))
      .expect(403);
    // Un prédicateur ne peut pas publier au nom du pasteur
    const own = await uploadAudio(preacher, 5);
    await saveDraft(preacher, seriesId, {
      episodes: [
        { title: 'Au nom d’un autre', mediaId: own, preacherId: pastorUserId },
      ],
    }).expect(403);
    expect(await draftTeachings(seriesId)).toBe(2);
  });

  it('propose la reprise du brouillon avec ses épisodes', async () => {
    const mine = await api()
      .get(`/api/v1/organizations/${orgId}/series-drafts`)
      .set(bearer(pastor))
      .expect(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({
      seriesId,
      episodeCount: 2,
      createdSeries: true,
      seriesIsDraft: true,
    });

    const resumed = await api()
      .get(`/api/v1/series/${seriesId}/draft`)
      .set(bearer(pastor))
      .expect(200);
    expect(resumed.body.draft.episodes.map((e: DraftEpisode) => e.id)).toEqual(
      episodes.map((e) => e.id),
    );
    expect(resumed.body.draft.series.title).toContain('Marcher par la foi');
    expect(resumed.body.draft.episodes[0].media.originalName).toMatch(
      /episode\.mp3$/,
    );
  });

  it('n’affiche aucun brouillon dans le catalogue public', async () => {
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    await processor.whenIdle();
    await api().get(`/api/v1/catalog/series/${seriesId}`).expect(404);
    await api().get(`/api/v1/catalog/teachings/${episodes[0].id}`).expect(404);
    const detail = await api()
      .get(`/api/v1/catalog/organizations/${orgSlug}`)
      .expect(200);
    expect(detail.body.series.map((s: { id: string }) => s.id)).not.toContain(
      seriesId,
    );
  });

  it('refuse l’envoi si une date prévue est déjà passée', async () => {
    await saveDraft(pastor, seriesId, {
      episodes: episodes.map((e, i) => ({
        id: e.id,
        title: e.title,
        mediaId: e.media.id,
        scheduledAt: i === 1 ? '2020-01-01T08:00:00.000Z' : null,
      })),
    }).expect(200);
    const res = await api()
      .post(`/api/v1/series/${seriesId}/draft/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(400);
    expect(res.body.message).toMatch(/épisode 2/);
  });

  it('envoie tous les épisodes d’un coup (un maintenant, un programmé)', async () => {
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    // Chaque épisode porte son propre message : petite description propre à l'épisode
    const summaries = [
      'Comment la foi se met en action au quotidien.',
      'Persévérer quand la réponse tarde.',
    ];
    const saved = await saveDraft(pastor, seriesId, {
      episodes: episodes.map((e, i) => ({
        id: e.id,
        title: e.title,
        description: summaries[i],
        mediaId: e.media.id,
        scheduledAt: i === 1 ? future : null,
      })),
    }).expect(200);
    expect(
      saved.body.episodes.map((e: { description: string }) => e.description),
    ).toEqual(summaries);
    await api()
      .post(`/api/v1/series/${seriesId}/draft/publish`)
      .set(bearer(pastor))
      .send({ expectedCount: 5 })
      .expect(409);

    const res = await api()
      .post(`/api/v1/series/${seriesId}/draft/publish`)
      .set(bearer(pastor))
      .send({ expectedCount: 2 })
      .expect(200);
    expect(res.body).toMatchObject({
      seriesId,
      status: 'PUBLISHED',
      count: 2,
      scheduledCount: 1,
    });
    expect(res.body.episodes[1].publishedAt).toBe(future);

    // Plus de brouillon, la série est visible avec l'épisode déjà publié
    const after = await api()
      .get(`/api/v1/series/${seriesId}/draft`)
      .set(bearer(pastor))
      .expect(200);
    expect(after.body).toEqual({ draft: null });
    const mine = await api()
      .get(`/api/v1/organizations/${orgId}/series-drafts`)
      .set(bearer(pastor))
      .expect(200);
    expect(mine.body).toHaveLength(0);
    const catalog = await api()
      .get(`/api/v1/catalog/series/${seriesId}`)
      .expect(200);
    expect(catalog.body.teachings ?? catalog.body.episodes).toHaveLength(1);
    // La description de chaque épisode est conservée à l'envoi, et visible dans l'app
    const stored = await prisma.teaching.findMany({
      where: { id: { in: res.body.episodes.map((e: { id: string }) => e.id) } },
      select: { id: true, description: true },
    });
    expect(
      res.body.episodes.map(
        (e: { id: string }) => stored.find((x) => x.id === e.id)?.description,
      ),
    ).toEqual(summaries);
    const visible = await api()
      .get(`/api/v1/catalog/teachings/${res.body.episodes[0].id}`)
      .expect(200);
    expect(visible.body.description).toBe(summaries[0]);

    // Un second clic ne crée rien de plus
    await api()
      .post(`/api/v1/series/${seriesId}/draft/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(404);
    expect(await draftTeachings(seriesId)).toBe(2);

    const audits = await prisma.auditLog.count({
      where: { entityId: seriesId, action: 'series.batch_publish' },
    });
    expect(audits).toBe(1);
  });

  it('envoie pour validation quand l’église mère l’exige', async () => {
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ requireContentApproval: true })
      .expect(200);
    const media = await uploadAudio(preacher, 3);
    const saved = await saveDraft(preacher, seriesId, {
      episodes: [{ title: 'Témoignage', mediaId: media }],
    }).expect(200);
    // À la suite des épisodes déjà envoyés
    expect(saved.body.episodes[0].episodeNumber).toBe(3);
    expect(saved.body.episodes[0].preacherId).toBe(preacherUserId);
    const res = await api()
      .post(`/api/v1/series/${seriesId}/draft/publish`)
      .set(bearer(preacher))
      .send({})
      .expect(200);
    expect(res.body.status).toBe('PENDING_APPROVAL');
    await api()
      .get(`/api/v1/catalog/teachings/${res.body.episodes[0].id}`)
      .expect(404);
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ requireContentApproval: false })
      .expect(200);
  });

  it('abandonne un brouillon : épisodes et série vide supprimés', async () => {
    const s = await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(pastor))
      .send({ title: `À jeter ${runTag}`, draft: true })
      .expect(201);
    await saveDraft(pastor, s.body.id, {
      episodes: [{ title: 'Brouillon', mediaId: mediaIds[3] }],
    }).expect(200);
    expect(await draftTeachings(s.body.id)).toBe(1);
    const res = await api()
      .delete(`/api/v1/series/${s.body.id}/draft`)
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toEqual({ deletedEpisodes: 1, deletedSeries: true });
    expect(await prisma.series.count({ where: { id: s.body.id } })).toBe(0);
    // Le fichier reste disponible dans la médiathèque
    await api()
      .get(`/api/v1/media/${mediaIds[3]}`)
      .set(bearer(pastor))
      .expect(200);
  });
});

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

interface SeriesItem {
  id: string;
  title: string;
  isDraft: boolean;
  nextEpisodeNumber: number;
  lastEpisode: {
    id: string;
    title: string;
    episodeNumber: number | null;
    preacherId: string;
    themeIds: string[];
  } | null;
}

/**
 * Formulaire « Nouvel enseignement » : message seul ou épisode d'une série / d'un podcast.
 * Date du message, rattachement et détachement d'une série existante, numéro d'épisode
 * proposé, reprise de mes brouillons et écoute du fichier avant publication.
 */
describe('Formulaire d’enseignement : type, série, date et brouillons (e2e)', () => {
  const runTag = `tf${Date.now().toString(36)}`;
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const dir = mkdtempSync(join(tmpdir(), 'eclesify-form-'));
  const audio = join(dir, 'culte-du-dimanche.mp3');

  let pastor: string; // ORG_ADMIN
  let pastorUserId: string;
  let preacher: string;
  let outsider: string;
  let orgId: string;
  let branchId: string;
  let mediaId: string;
  let themeIds: string[];
  let podcastId: string;
  let draftSeriesId: string;
  let teachingId: string;

  const listSeries = async () =>
    (
      await api()
        .get(`/api/v1/branches/${branchId}/series`)
        .set(bearer(pastor))
        .expect(200)
    ).body as SeriesItem[];

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      audio,
    ]);
    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    prisma = app.get(PrismaService);
    const superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-${runTag}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Paul',
        lastName: 'Yao',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    pastorUserId = (await api().get('/api/v1/auth/me').set(bearer(pastor))).body
      .id;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église Formulaire ${runTag}` })
      .expect(201);
    orgId = org.body.id;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const branch = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Cocody' })
      .expect(201);
    branchId = branch.body.id;

    const phone = randomCiPhone();
    await api()
      .post(`/api/v1/branches/${branchId}/members`)
      .set(bearer(pastor))
      .send({
        country: 'CI',
        phone,
        role: 'PREACHER',
        firstName: 'Esther',
        lastName: 'Koné',
      })
      .expect(201);
    preacher = await loginWithOtp(app, phone);

    const media = await api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', 'AUDIO')
      .attach('file', audio, { contentType: 'audio/mpeg' })
      .expect(201);
    mediaId = media.body.id;
    await processor.whenIdle();

    const themes = await api().get('/api/v1/catalog/themes').expect(200);
    themeIds = (themes.body as { id: string }[]).slice(0, 2).map((t) => t.id);
  });

  afterAll(async () => {
    await processor.whenIdle();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('donne un lien d’écoute du fichier avant publication', async () => {
    const res = await api()
      .get(`/api/v1/media/${mediaId}`)
      .set(bearer(pastor))
      .expect(200);
    expect(res.body.kind).toBe('AUDIO');
    expect(res.body.previewUrl).toBeTruthy();
    expect(res.body).not.toHaveProperty('originalPath');
    await api()
      .get(`/api/v1/media/${mediaId}`)
      .set(bearer(outsider))
      .expect(403);
  });

  it('crée une série en ligne : numéro 1 proposé, pas encore de dernier épisode', async () => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(pastor))
      .send({
        title: `Grâce du matin ${runTag}`,
        description: 'Une courte méditation chaque matin.',
        type: 'PODCAST',
      })
      .expect(201);
    podcastId = res.body.id;
    expect(res.body).toMatchObject({
      type: 'PODCAST',
      nextEpisodeNumber: 1,
      lastEpisode: null,
    });
    // Un prédicateur ne peut pas créer de série
    await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(preacher))
      .send({ title: `Interdite ${runTag}` })
      .expect(403);
  });

  it('enregistre la date du message et la retrouve, la modifie ou l’efface', async () => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({
        title: 'Culte du dimanche',
        mediaId,
        preachedOn: '2026-12-13',
        seriesId: podcastId,
        episodeNumber: 1,
        themeIds,
        commentsEnabled: false,
      })
      .expect(201);
    teachingId = res.body.id;
    expect(res.body.preachedOn).toMatch(/^2026-12-13/);
    expect(res.body.status).toBe('DRAFT');
    expect(res.body.commentsEnabled).toBe(false);

    const changed = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ preachedOn: '2026-12-06' })
      .expect(200);
    expect(changed.body.preachedOn).toMatch(/^2026-12-06/);
    // Un PATCH sans la date ne l'efface pas
    const kept = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ title: 'Culte du dimanche matin' })
      .expect(200);
    expect(kept.body.preachedOn).toMatch(/^2026-12-06/);

    const bad = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ preachedOn: '13/12/2026' })
      .expect(400);
    expect(JSON.stringify(bad.body.message)).toMatch(/AAAA-MM-JJ/);
  });

  it('propose le numéro suivant et le dernier épisode de chaque série', async () => {
    const podcast = (await listSeries()).find((s) => s.id === podcastId)!;
    expect(podcast.nextEpisodeNumber).toBe(2);
    expect(podcast.lastEpisode).toMatchObject({
      id: teachingId,
      title: 'Culte du dimanche matin',
      episodeNumber: 1,
      preacherId: pastorUserId,
    });
    expect([...podcast.lastEpisode!.themeIds].sort()).toEqual(
      [...themeIds].sort(),
    );
  });

  it('détache l’enseignement de sa série (numéro retiré) puis le rattache à une autre', async () => {
    const detached = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ seriesId: null, episodeNumber: 4 })
      .expect(200);
    expect(detached.body.seriesId).toBeNull();
    expect(detached.body.series).toBeNull();
    expect(detached.body.episodeNumber).toBeNull();
    expect(
      (await listSeries()).find((s) => s.id === podcastId)!.lastEpisode,
    ).toBeNull();

    // Publication en message seul, puis rattachement à une série encore en préparation
    await api()
      .post(`/api/v1/teachings/${teachingId}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);
    const draftSeries = await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(pastor))
      .send({ title: `La foi en 5 étapes ${runTag}`, draft: true })
      .expect(201);
    draftSeriesId = draftSeries.body.id;
    const attached = await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ seriesId: draftSeriesId, episodeNumber: 1 })
      .expect(200);
    expect(attached.body.series).toMatchObject({ id: draftSeriesId });
    expect(attached.body.episodeNumber).toBe(1);
    // L'épisode est déjà publié : la série devient visible
    const series = (await listSeries()).find((s) => s.id === draftSeriesId)!;
    expect(series.isDraft).toBe(false);
    expect(series.nextEpisodeNumber).toBe(2);

    const audits = await prisma.auditLog.findMany({
      where: {
        entityId: teachingId,
        action: { in: ['teaching.series_attach', 'teaching.series_detach'] },
      },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'teaching.series_detach',
      'teaching.series_attach',
    ]);

    // Une série d'une autre branche est refusée
    const other = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Bingerville' })
      .expect(201);
    const elsewhere = await api()
      .post(`/api/v1/branches/${other.body.id}/series`)
      .set(bearer(pastor))
      .send({ title: `Ailleurs ${runTag}` })
      .expect(201);
    await api()
      .patch(`/api/v1/teachings/${teachingId}`)
      .set(bearer(pastor))
      .send({ seriesId: elsewhere.body.id })
      .expect(400);
  });

  it('liste mes brouillons de messages seuls, sans ceux des autres ni les envois groupés', async () => {
    const mine = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(preacher))
      .send({ title: 'Méditation du soir', mediaId })
      .expect(201);
    // Brouillon d'un envoi groupé : repris par son propre encart, pas ici
    await api()
      .put(`/api/v1/series/${podcastId}/draft`)
      .set(bearer(preacher))
      .send({ episodes: [{ title: 'Épisode en lot', mediaId }] })
      .expect(200);

    const res = await api()
      .get(`/api/v1/organizations/${orgId}/teaching-drafts`)
      .set(bearer(preacher))
      .expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      id: mine.body.id,
      title: 'Méditation du soir',
      branch: { id: branchId },
      series: null,
      media: { kind: 'AUDIO' },
    });

    // Le pasteur n'a aucun brouillon (son message est publié)
    const pastorDrafts = await api()
      .get(`/api/v1/organizations/${orgId}/teaching-drafts`)
      .set(bearer(pastor))
      .expect(200);
    expect(pastorDrafts.body).toHaveLength(0);

    await api()
      .get(`/api/v1/organizations/${orgId}/teaching-drafts`)
      .set(bearer(outsider))
      .expect(403);
  });
});

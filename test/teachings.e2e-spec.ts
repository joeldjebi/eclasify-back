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

/**
 * Scénario : un prédicateur envoie un audio, crée un enseignement dans une série ;
 * l'église mère exige une validation ; une fois publié, l'enseignement apparaît
 * dans le catalogue de l'app mobile avec un lien d'écoute.
 */
describe('Contenus : médias, enseignements, catalogue (e2e)', () => {
  const runTag = `t${Date.now().toString(36)}`;
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  // Fichiers de test fabriqués avec ffmpeg
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-fixtures-'));
  const audioPath = join(dir, 'predication.mp3');
  const imagePath = join(dir, 'couverture.png');
  const fakeAudioPath = join(dir, 'faux.mp3');
  const fakeImagePath = join(dir, 'faux.png');

  let pastor: string; // ORG_ADMIN
  let preacher: string;
  let outsider: string;
  let superAdmin: string;
  let preacherUserId: string;
  let pastorUserId: string;

  let orgId: string;
  let branchId: string;
  let audioId: string;
  let coverId: string;
  let failedAudioId: string;
  let seriesId: string;
  let teachingId: string;

  const upload = (
    token: string,
    branch: string,
    path: string,
    kind: string,
    contentType: string,
  ) =>
    api()
      .post(`/api/v1/branches/${branch}/media`)
      .set(bearer(token))
      .field('kind', kind)
      .attach('file', path, { contentType });

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      audioPath,
    ]);
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x64',
      '-frames:v',
      '1',
      imagePath,
    ]);
    writeFileSync(fakeAudioPath, 'ceci n’est pas un fichier audio');
    writeFileSync(fakeImagePath, 'ceci n’est pas une image');

    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-contenus-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Marc',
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
      // Nom unique : la base de test garde les ministères des passages précédents
      .send({ country: 'CI', name: `Église Parole de Vie ${runTag}` })
      .expect(201);
    orgId = org.body.id;

    const branch = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Cocody' })
      .expect(201);
    branchId = branch.body.id;

    const preacherPhone = randomCiPhone();
    const member = await api()
      .post(`/api/v1/branches/${branchId}/members`)
      .set(bearer(pastor))
      .send({
        country: 'CI',
        phone: preacherPhone,
        role: 'PREACHER',
        firstName: 'Paul',
        lastName: 'Koffi',
      })
      .expect(201);
    preacherUserId = member.body.user.id;
    preacher = await loginWithOtp(app, preacherPhone);
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('Médias', () => {
    it('reçoit un audio et le compresse en arrière-plan', async () => {
      const res = await upload(
        preacher,
        branchId,
        audioPath,
        'AUDIO',
        'audio/mpeg',
      ).expect(201);
      expect(res.body.status).toBe('PROCESSING');
      expect(res.body.originalName).toBe('predication.mp3');
      expect(typeof res.body.sizeBytes).toBe('number');
      audioId = res.body.id;

      await processor.whenIdle();
      const media = await api()
        .get(`/api/v1/media/${audioId}`)
        .set(bearer(preacher))
        .expect(200);
      expect(media.body.status).toBe('READY');
      expect(media.body.durationSec).toBe(3);
    });

    it('marque en échec un faux fichier audio', async () => {
      const res = await upload(
        preacher,
        branchId,
        fakeAudioPath,
        'AUDIO',
        'audio/mpeg',
      ).expect(201);
      failedAudioId = res.body.id;
      await processor.whenIdle();
      const media = await api()
        .get(`/api/v1/media/${failedAudioId}`)
        .set(bearer(preacher))
        .expect(200);
      expect(media.body.status).toBe('FAILED');
      expect(media.body.error).toBeTruthy();
    });

    it('accepte une vraie image et refuse un faux PNG ou un mauvais format', async () => {
      const ok = await upload(
        preacher,
        branchId,
        imagePath,
        'IMAGE',
        'image/png',
      ).expect(201);
      expect(ok.body.status).toBe('READY');
      coverId = ok.body.id;

      await upload(
        preacher,
        branchId,
        fakeImagePath,
        'IMAGE',
        'image/png',
      ).expect(400);
      await upload(preacher, branchId, imagePath, 'AUDIO', 'image/png').expect(
        400,
      );
    });

    it('refuse un envoi hors de son organisation', async () => {
      await upload(outsider, branchId, imagePath, 'IMAGE', 'image/png').expect(
        403,
      );
      await api()
        .get(`/api/v1/media/${audioId}`)
        .set(bearer(outsider))
        .expect(403);
    });
  });

  describe('Séries et enseignements', () => {
    it('crée une série (responsable seulement)', async () => {
      await api()
        .post(`/api/v1/branches/${branchId}/series`)
        .set(bearer(preacher))
        .send({ title: 'La foi' })
        .expect(403);

      const res = await api()
        .post(`/api/v1/branches/${branchId}/series`)
        .set(bearer(pastor))
        .send({ title: 'Marcher par la foi', type: 'PODCAST', coverId })
        .expect(201);
      seriesId = res.body.id;
    });

    it('le prédicateur crée un brouillon pour lui-même seulement', async () => {
      await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(preacher))
        .send({ title: 'Au nom d’un autre', preacherId: pastorUserId })
        .expect(403);

      const res = await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(preacher))
        .send({
          title: 'La foi qui déplace les montagnes',
          description: 'Épisode 1',
          bibleReferences: ['Matthieu 17:20', 'Hébreux 11:1'],
          seriesId,
          episodeNumber: 1,
          mediaId: audioId,
          coverId,
        })
        .expect(201);
      teachingId = res.body.id;
      expect(res.body.status).toBe('DRAFT');
      expect(res.body.preacher.id).toBe(preacherUserId);
      expect(res.body.media.durationSec).toBe(3);
    });

    it('refuse un fichier d’une autre organisation', async () => {
      const other = await api()
        .post('/api/v1/organizations')
        .set(bearer(outsider))
        .send({ country: 'CI', name: 'Autre ministère' })
        .expect(201);
      const foreign = await upload(
        outsider,
        other.body.mainBranchId,
        imagePath,
        'IMAGE',
        'image/png',
      ).expect(201);

      await api()
        .patch(`/api/v1/teachings/${teachingId}`)
        .set(bearer(preacher))
        .send({ coverId: foreign.body.id })
        .expect(400);
    });

    it('ne publie pas tant que le ministère n’est pas vérifié', async () => {
      await api()
        .post(`/api/v1/teachings/${teachingId}/publish`)
        .set(bearer(preacher))
        .send({})
        .expect(403);

      await api()
        .patch(`/api/v1/admin/organizations/${orgId}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
    });

    it('ne publie pas avec un audio en échec', async () => {
      await api()
        .patch(`/api/v1/teachings/${teachingId}`)
        .set(bearer(preacher))
        .send({ mediaId: failedAudioId })
        .expect(200);
      await api()
        .post(`/api/v1/teachings/${teachingId}/publish`)
        .set(bearer(preacher))
        .send({})
        .expect(400);
      await api()
        .patch(`/api/v1/teachings/${teachingId}`)
        .set(bearer(preacher))
        .send({ mediaId: audioId })
        .expect(200);
    });

    it('passe par la validation de l’église mère quand elle l’exige', async () => {
      await api()
        .patch(`/api/v1/organizations/${orgId}`)
        .set(bearer(pastor))
        .send({ requireContentApproval: true })
        .expect(200);

      const submitted = await api()
        .post(`/api/v1/teachings/${teachingId}/publish`)
        .set(bearer(preacher))
        .send({})
        .expect(200);
      expect(submitted.body.status).toBe('PENDING_APPROVAL');

      // Pas encore visible dans l'app
      await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(404);

      const pending = await api()
        .get(`/api/v1/organizations/${orgId}/teachings/pending`)
        .set(bearer(pastor))
        .expect(200);
      expect(pending.body.map((t: { id: string }) => t.id)).toContain(
        teachingId,
      );

      // Le prédicateur ne valide pas lui-même
      await api()
        .post(`/api/v1/teachings/${teachingId}/approve`)
        .set(bearer(preacher))
        .expect(403);

      // Refus avec motif : retour en brouillon
      const rejected = await api()
        .post(`/api/v1/teachings/${teachingId}/reject`)
        .set(bearer(pastor))
        .send({ note: 'Merci de préciser les versets.' })
        .expect(200);
      expect(rejected.body.status).toBe('DRAFT');
      expect(rejected.body.reviewNote).toBe('Merci de préciser les versets.');

      // Nouvelle soumission, puis validation
      await api()
        .post(`/api/v1/teachings/${teachingId}/publish`)
        .set(bearer(preacher))
        .send({})
        .expect(200);
      const approved = await api()
        .post(`/api/v1/teachings/${teachingId}/approve`)
        .set(bearer(pastor))
        .expect(200);
      expect(approved.body.status).toBe('PUBLISHED');
      expect(approved.body.publishedAt).not.toBeNull();
    });

    it('programme une publication future (invisible jusqu’à la date)', async () => {
      const draft = await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(pastor))
        .send({
          title: 'Message de dimanche prochain',
          mediaId: audioId,
          preacherId: preacherUserId,
        })
        .expect(201);

      await api()
        .post(`/api/v1/teachings/${draft.body.id}/publish`)
        .set(bearer(pastor))
        .send({ scheduledAt: '2020-01-01T00:00:00Z' })
        .expect(400);

      const scheduled = await api()
        .post(`/api/v1/teachings/${draft.body.id}/publish`)
        .set(bearer(pastor))
        .send({ scheduledAt: new Date(Date.now() + 86_400_000).toISOString() })
        .expect(200);
      // ORG_ADMIN : pas de validation nécessaire
      expect(scheduled.body.status).toBe('PUBLISHED');

      await api().get(`/api/v1/catalog/teachings/${draft.body.id}`).expect(404);
    });
  });

  describe('Catalogue (app mobile)', () => {
    it('liste le ministère vérifié et sa série', async () => {
      const orgs = await api()
        .get(`/api/v1/catalog/organizations?search=${runTag}`)
        .expect(200);
      const org = orgs.body.items.find((o: { id: string }) => o.id === orgId);
      expect(org).toBeDefined();

      const page = await api()
        .get(`/api/v1/catalog/organizations/${org.slug}`)
        .expect(200);
      expect(page.body.series.map((s: { id: string }) => s.id)).toEqual([
        seriesId,
      ]);

      const series = await api()
        .get(`/api/v1/catalog/series/${seriesId}`)
        .expect(200);
      expect(series.body.teachings).toHaveLength(1);
      expect(series.body.coverUrl).toContain('/api/v1/files/');
    });

    it('liste les enseignements publiés, sans lien d’écoute dans la liste', async () => {
      const res = await api()
        .get(`/api/v1/catalog/teachings?organizationId=${orgId}`)
        .expect(200);
      expect(res.body.total).toBe(1);
      const item = res.body.items[0];
      expect(item.id).toBe(teachingId);
      expect(item.durationSec).toBe(3);
      expect(item.preacher.firstName).toBe('Paul');
      expect(item.branch.organization.id).toBe(orgId);
      expect(item.coverUrl).toBeTruthy();
      expect(item.streamUrl).toBeUndefined();
    });

    it('donne un lien d’écoute signé, lisible et par morceaux (Range)', async () => {
      const res = await api()
        .get(`/api/v1/catalog/teachings/${teachingId}`)
        .expect(200);
      const url = new URL(res.body.streamUrl);
      const path = url.pathname + url.search;

      const full = await api().get(path).buffer(true).expect(200);
      expect(full.headers['content-type']).toMatch(/audio\/mp4/);
      expect(Number(full.headers['content-length'])).toBeGreaterThan(1000);

      await api().get(path).set('Range', 'bytes=0-99').expect(206);

      // Signature modifiée : refusée
      await api()
        .get(path.replace(/signature=./, 'signature=X'))
        .expect(403);
    });

    it('enregistre les écoutes, avec ou sans compte', async () => {
      await api()
        .post(`/api/v1/catalog/teachings/${teachingId}/listens`)
        .send({ secondsListened: 3 })
        .expect(204);
      await api()
        .post(`/api/v1/catalog/teachings/${teachingId}/listens`)
        .set(bearer(outsider))
        .send({ secondsListened: 2 })
        .expect(204);

      const detail = await api()
        .get(`/api/v1/teachings/${teachingId}`)
        .set(bearer(preacher))
        .expect(200);
      expect(detail.body.stats).toMatchObject({
        listens: 2,
        secondsListened: 5,
        qualifiedListens: 0,
        likes: 0,
      });
    });

    it('alimente le tableau de bord du back-office', async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgId}/dashboard?days=7`)
        .set(bearer(pastor))
        .expect(200);
      // L'enseignement validé + celui programmé
      expect(res.body.teachings.published).toBe(2);
      expect(res.body.listens.total).toBe(2);
      expect(res.body.listens.secondsListened).toBe(5);
      expect(res.body.listens.perDay).toHaveLength(8);
      expect(res.body.listens.perDay.at(-1).listens).toBe(2);
      expect(res.body.topTeachings[0]).toEqual({
        id: teachingId,
        title: 'La foi qui déplace les montagnes',
        listens: 2,
      });
      expect(res.body.activeBranches).toBe(2);
      expect(res.body.teamMembers).toBe(2);

      await api()
        .get(`/api/v1/organizations/${orgId}/dashboard?days=12`)
        .set(bearer(pastor))
        .expect(400);
      await api()
        .get(`/api/v1/organizations/${orgId}/dashboard`)
        .set(bearer(outsider))
        .expect(403);
    });

    it('retire un enseignement archivé du catalogue', async () => {
      await api()
        .post(`/api/v1/teachings/${teachingId}/archive`)
        .set(bearer(preacher))
        .expect(200);
      await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(404);
      await api()
        .patch(`/api/v1/teachings/${teachingId}`)
        .set(bearer(preacher))
        .send({ title: 'x y' })
        .expect(400);
    });
  });
});

import { INestApplication } from '@nestjs/common';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

/**
 * Témoignages V2 : droit de témoigner (80 % réellement écoutés, série, présent au culte),
 * notes vocales et vidéos (durée, taille, consentement, pas d'anonymat), messages en anglais.
 * Base de test persistante : ministères au nom unique pour chaque exécution.
 */
describe('Témoignages V2 (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let processor: MediaProcessorService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-tem2-'));
  const tag = `TemV2${Date.now()}`;

  let superAdmin: string;
  let pastor: string;
  let pastorId: string;
  let org: { id: string; branchId: string };
  let single: string;
  let seriesId: string;
  let episodes: string[] = [];
  const users: Record<string, { id: string; token: string }> = {};

  const TEXT =
    "Ce message m'a rappelé que Dieu reste fidèle, même dans l'épreuve.";
  const REASONS = ['CONSOLED'];

  const believer = async (key: string, firstName: string) => {
    const u = await prisma.user.create({
      data: {
        phone: `+225${randomCiPhone()}`,
        firstName,
        lastName: 'Testeur',
      },
    });
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken };
  };
  const tok = (k: string) => users[k].token;

  const createTeaching = async (title: string, extra: object = {}) => {
    const media = await prisma.mediaFile.create({
      data: {
        organizationId: org.id,
        kind: 'AUDIO',
        originalPath: `test/${tag}/${title}.mp3`,
        streamPath: `test/${tag}/${title}.m4a`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 600,
        status: 'READY',
      },
    });
    const t = await prisma.teaching.create({
      data: {
        branchId: org.branchId,
        preacherId: pastorId,
        createdById: pastorId,
        title: `${tag} ${title}`,
        bibleReferences: [],
        mediaId: media.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
        ...extra,
      },
    });
    return t.id;
  };

  const progress = (
    key: string,
    teachingId: string,
    body: Record<string, unknown>,
  ) =>
    api()
      .put(`/api/v1/me/progress/${teachingId}`)
      .set(bearer(tok(key)))
      .send(body);

  /** Écoute hors ligne synchronisée plus tard : date ancienne, cumul envoyé. */
  const listenOffline = (
    key: string,
    teachingId: string,
    listenedSec: number,
  ) =>
    progress(key, teachingId, {
      positionSec: listenedSec,
      listenedSec,
      updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    }).expect(200);

  const eligibility = async (key: string, teachingId: string) =>
    (
      await api()
        .get(`/api/v1/teachings/${teachingId}/testimony-eligibility`)
        .set(bearer(tok(key)))
        .expect(200)
    ).body as {
      eligible: boolean;
      listenedPercent: number;
      requiredPercent: number;
      reason: string;
      canClaimAttendance: boolean;
    };

  const react = (key: string, teachingId: string, body: object, lang = 'fr') =>
    api()
      .post(`/api/v1/teachings/${teachingId}/impact`)
      .set({ ...bearer(tok(key)), 'Accept-Language': lang })
      .send(body);

  const upload = (
    key: string,
    format: string,
    file: string,
    mime: string,
    lang = 'fr',
  ) =>
    api()
      .post('/api/v1/testimonies/media')
      .set({ ...bearer(tok(key)), 'Accept-Language': lang })
      .field('format', format)
      .attach('file', readFileSync(file), {
        filename: file,
        contentType: mime,
      });

  const ffmpeg = (...args: string[]) =>
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

  const files = {
    voice: join(dir, 'voix.m4a'),
    voiceWebm: join(dir, 'voix.webm'),
    voiceLong: join(dir, 'voix-longue.m4a'),
    voiceHuge: join(dir, 'voix-lourde.wav'),
    video: join(dir, 'video.mp4'),
    videoLong: join(dir, 'video-longue.mp4'),
  };

  beforeAll(async () => {
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-c:a',
      'aac',
      files.voice,
    );
    // WebM de navigateur : écrit en flux, sans durée dans l'en-tête
    const webm = spawnSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=4',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      'pipe:1',
    ]);
    writeFileSync(files.voiceWebm, webm.stdout);
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=125',
      '-ac',
      '1',
      '-c:a',
      'aac',
      '-b:a',
      '16k',
      files.voiceLong,
    );
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      '700',
      '-c:a',
      'pcm_s16le',
      files.voiceHuge,
    );
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=360x640:rate=15:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      files.video,
    );
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x284:rate=5:duration=95',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      files.videoLong,
    );

    app = await createTestApp();
    prisma = app.get(PrismaService);
    processor = app.get(MediaProcessorService);
    superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    pastorId = (await api().get('/api/v1/auth/me').set(bearer(pastor))).body
      .id as string;
    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${created.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const detail = await api()
      .get(`/api/v1/organizations/${created.body.id}`)
      .set(bearer(pastor))
      .expect(200);
    org = { id: created.body.id, branchId: detail.body.mainBranchId };

    single = await createTeaching('Message seul');
    const series = await prisma.series.create({
      data: { branchId: org.branchId, title: `${tag} Série`, type: 'SERIES' },
    });
    seriesId = series.id;
    episodes = [
      await createTeaching('Épisode 1', { seriesId, episodeNumber: 1 }),
      await createTeaching('Épisode 2', { seriesId, episodeNumber: 2 }),
    ];
    for (const [k, n] of [
      ['a', 'Awa'],
      ['b', 'Boris'],
      ['c', 'Chloé'],
      ['d', 'David'],
      ['e', 'Eli'],
      ['f', 'Fanta'],
      ['g', 'Grace'],
      ['h', 'Hugo'],
    ] as const) {
      await believer(k, n);
    }
  }, 120_000);

  afterAll(async () => {
    await processor.whenIdle();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('Mesure du temps réellement écouté', () => {
    it('un fidèle qui n’a rien écouté n’est pas éligible, et peut déclarer sa présence', async () => {
      expect(await eligibility('a', single)).toEqual({
        eligible: false,
        listenedPercent: 0,
        requiredPercent: 80,
        reason: 'NOT_ENOUGH_LISTENED',
        hasTestimony: false,
        canClaimAttendance: true,
      });
    });

    it('sauter à la fin sans écouter ne débloque rien (ancien client, ou cumul absent)', async () => {
      await progress('a', single, { positionSec: 0 }).expect(200);
      const res = await progress('a', single, { positionSec: 600 }).expect(200);
      expect(res.body.listenedSec).toBe(0);
      expect(res.body.completed).toBe(true); // la position finale reste enregistrée
      const e = await eligibility('a', single);
      expect(e.eligible).toBe(false);
      expect(e.listenedPercent).toBe(0);
      const refused = await react('a', single, {
        reasons: REASONS,
        testimony: TEXT,
      }).expect(403);
      expect(refused.body.message).toMatch(/80 %/);
    });

    it('en direct, un cumul envoyé d’un coup est borné au rythme crédible', async () => {
      await progress('b', single, { positionSec: 0, listenedSec: 0 }).expect(
        200,
      );
      const res = await progress('b', single, {
        positionSec: 600,
        listenedSec: 600,
      }).expect(200);
      expect(res.body.listenedSec).toBeLessThanOrEqual(60);
      expect((await eligibility('b', single)).eligible).toBe(false);
    });

    it('un ancien client qui avance régulièrement est crédité', async () => {
      await progress('c', single, { positionSec: 10 }).expect(200);
      await prisma.playbackProgress.updateMany({
        where: { userId: users.c.id, teachingId: single },
        data: { listenedSyncedAt: new Date(Date.now() - 30_000) },
      });
      const res = await progress('c', single, { positionSec: 50 }).expect(200);
      expect(res.body.listenedSec).toBe(40);
    });

    it('à 79 % : refusée ; à 80 % réels (écoute hors ligne synchronisée) : acceptée', async () => {
      await listenOffline('d', single, 479);
      const e79 = await eligibility('d', single);
      expect(e79).toMatchObject({ eligible: false, listenedPercent: 79 });
      await react('d', single, { reasons: REASONS, testimony: TEXT }).expect(
        403,
      );

      await listenOffline('d', single, 480);
      const e80 = await eligibility('d', single);
      expect(e80).toMatchObject({
        eligible: true,
        listenedPercent: 80,
        reason: 'ELIGIBLE',
        canClaimAttendance: false,
      });
      const ok = await react('d', single, {
        reasons: REASONS,
        testimony: TEXT,
      }).expect(200);
      expect(ok.body.testimony.status).toBe('PENDING');
      const stored = await prisma.testimony.findUniqueOrThrow({
        where: { id: ok.body.testimony.id },
      });
      expect(stored).toMatchObject({
        listenedPercent: 80,
        attendedService: false,
        format: 'TEXT',
      });
    });

    it('le cumul ne diminue jamais et une position plus ancienne compte quand même', async () => {
      await listenOffline('d', single, 100);
      expect((await eligibility('d', single)).listenedPercent).toBe(80);
    });
  });

  describe('J’étais présent au culte', () => {
    it('débloque sans les 80 %, avec la mention pour l’église, relecture obligatoire', async () => {
      const res = await react('e', single, {
        reasons: REASONS,
        testimony: TEXT,
        attendedService: true,
      }).expect(200);
      expect(res.body.testimony.status).toBe('PENDING');
      const list = await api()
        .get(`/api/v1/organizations/${org.id}/testimonies`)
        .set(bearer(pastor))
        .expect(200);
      const item = list.body.items.find(
        (i: { id: string }) => i.id === res.body.testimony.id,
      );
      expect(item).toMatchObject({
        attendedService: true,
        listenedPercent: 0,
        format: 'TEXT',
        media: null,
      });
      // jamais visible publiquement avant validation
      const pub = await api()
        .get(`/api/v1/teachings/${single}/testimonies`)
        .expect(200);
      expect(pub.body.items.map((i: { id: string }) => i.id)).not.toContain(
        res.body.testimony.id,
      );
    });
  });

  describe('Série ou podcast', () => {
    it('débloquée dès qu’un épisode est écouté à 80 %, rattachée à la série et à l’épisode', async () => {
      const before = await api()
        .get(`/api/v1/series/${seriesId}/testimony-eligibility`)
        .set(bearer(tok('f')))
        .expect(200);
      expect(before.body).toMatchObject({
        eligible: false,
        listenedPercent: 0,
      });

      await listenOffline('f', episodes[0], 120); // 20 % de l'épisode 1
      await listenOffline('f', episodes[1], 500); // 83 % de l'épisode 2
      const e = await api()
        .get(`/api/v1/series/${seriesId}/testimony-eligibility`)
        .set(bearer(tok('f')))
        .expect(200);
      expect(e.body).toMatchObject({
        eligible: true,
        listenedPercent: 83,
        reason: 'ELIGIBLE',
        episode: { id: episodes[1], episodeNumber: 2, listenedPercent: 83 },
      });

      const res = await api()
        .post(`/api/v1/series/${seriesId}/testimonies`)
        .set(bearer(tok('f')))
        .send({ reasons: REASONS, testimony: TEXT })
        .expect(200);
      const stored = await prisma.testimony.findUniqueOrThrow({
        where: { id: res.body.testimony.id },
      });
      expect(stored).toMatchObject({ seriesId, teachingId: episodes[1] });
      await api()
        .patch(`/api/v1/testimonies/${stored.id}/moderation`)
        .set(bearer(pastor))
        .send({ action: 'approve' })
        .expect(200);
      const pub = await api()
        .get(`/api/v1/series/${seriesId}/testimonies`)
        .expect(200);
      expect(pub.body.items).toHaveLength(1);
      expect(pub.body.items[0]).toMatchObject({
        series: { id: seriesId },
        teaching: { id: episodes[1] },
      });
      // l'épisode porte aussi le témoignage
      const ep = await api()
        .get(`/api/v1/teachings/${episodes[1]}/testimonies`)
        .expect(200);
      expect(ep.body.items).toHaveLength(1);
      expect(ep.body.items[0].series).toMatchObject({ id: seriesId });
    });

    it('un témoignage écrit directement sur un épisode est aussi rattaché à la série', async () => {
      await listenOffline('e', episodes[0], 540);
      const res = await react('e', episodes[0], {
        reasons: REASONS,
        testimony: TEXT,
      }).expect(200);
      const stored = await prisma.testimony.findUniqueOrThrow({
        where: { id: res.body.testimony.id },
      });
      expect(stored).toMatchObject({ seriesId, teachingId: episodes[0] });
    });

    it('moins de 80 % sur tous les épisodes : refusé', async () => {
      await listenOffline('g', episodes[0], 300);
      await api()
        .post(`/api/v1/series/${seriesId}/testimonies`)
        .set(bearer(tok('g')))
        .send({ reasons: REASONS, testimony: TEXT })
        .expect(403);
    });
  });

  describe('Note vocale', () => {
    let voiceMediaId: string;
    let testimonyId: string;

    beforeAll(async () => {
      await listenOffline('h', single, 600);
    });

    it('envoi : type, taille et durée vérifiés par le serveur', async () => {
      const tooLong = await upload(
        'h',
        'VOICE',
        files.voiceLong,
        'audio/mp4',
      ).expect(400);
      expect(tooLong.body.message).toMatch(/2 minutes/);
      await upload('h', 'VOICE', files.voiceHuge, 'audio/wav').expect(413);
      await upload('h', 'VOICE', files.video, 'video/mp4').expect(400); // pas une note vocale
      await upload('h', 'VOICE', files.voice, 'application/pdf').expect(400);
      await upload('h', 'AUDIO', files.voice, 'audio/mp4').expect(400);
      const en = await upload(
        'h',
        'VOICE',
        files.voiceLong,
        'audio/mp4',
        'en',
      ).expect(400);
      expect(en.body.message).toBe(
        'Your voice note is longer than 2 minutes. Shorten it and try again.',
      );
      await api()
        .post('/api/v1/testimonies/media')
        .field('format', 'VOICE')
        .expect(401);
    });

    it('une note vocale valide est compressée en arrière-plan', async () => {
      const res = await upload('h', 'VOICE', files.voice, 'audio/mp4').expect(
        201,
      );
      voiceMediaId = res.body.id;
      expect(res.body).toMatchObject({ format: 'VOICE', status: 'PROCESSING' });
      expect(res.body.durationSec).toBe(3);
      const db = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: voiceMediaId },
      });
      expect(db).toMatchObject({
        forTestimony: true,
        organizationId: null,
        kind: 'AUDIO',
      });
      await processor.whenIdle();
      const status = await api()
        .get(`/api/v1/testimonies/media/${voiceMediaId}`)
        .set(bearer(tok('h')))
        .expect(200);
      expect(status.body.status).toBe('READY');
      // un autre fidèle ne voit pas ce fichier
      await api()
        .get(`/api/v1/testimonies/media/${voiceMediaId}`)
        .set(bearer(tok('a')))
        .expect(404);
    });

    it('un WebM de navigateur sans durée dans l’en-tête est accepté (durée mesurée)', async () => {
      const res = await upload(
        'h',
        'VOICE',
        files.voiceWebm,
        'audio/webm;codecs=opus',
      ).expect(201);
      expect(res.body.durationSec).toBeGreaterThanOrEqual(3);
      expect(res.body.durationSec).toBeLessThanOrEqual(5);
      await processor.whenIdle();
      const status = await api()
        .get(`/api/v1/testimonies/media/${res.body.id}`)
        .set(bearer(tok('h')))
        .expect(200);
      expect(status.body.status).toBe('READY');
      await prisma.mediaFile.delete({ where: { id: res.body.id } });
    });

    it('consentement obligatoire, pas d’anonymat, fichier d’un autre refusé', async () => {
      const body = { reasons: REASONS, format: 'VOICE', mediaId: voiceMediaId };
      const noConsent = await react('h', single, body).expect(400);
      expect(noConsent.body.message).toMatch(/consentement/);
      await react('h', single, { ...body, consentMedia: false }).expect(400);
      const anon = await react('h', single, {
        ...body,
        consentMedia: true,
        anonymous: true,
      }).expect(400);
      expect(anon.body.message).toMatch(/anonyme/);
      // textes en anglais
      const enConsent = await react('h', single, body, 'en').expect(400);
      expect(enConsent.body.message).toBe(
        'To share your voice or your face, please tick the consent box.',
      );
      const enAnon = await react(
        'h',
        single,
        { ...body, consentMedia: true, anonymous: true },
        'en',
      ).expect(400);
      expect(enAnon.body.message).toMatch(/can’t be anonymous/);
      // fichier envoyé par un autre fidèle
      await react('a', single, {
        ...body,
        consentMedia: true,
        attendedService: true,
      }).expect(404);
      // format incohérent avec le fichier
      await react('h', single, {
        reasons: REASONS,
        format: 'VIDEO',
        mediaId: voiceMediaId,
        consentMedia: true,
      }).expect(400);
      // un fichier sans format
      await react('h', single, {
        reasons: REASONS,
        mediaId: voiceMediaId,
        consentMedia: true,
      }).expect(400);
    });

    it('témoignage vocal : consentement daté, relecture, lecture par l’église puis affichage public', async () => {
      const res = await react('h', single, {
        reasons: REASONS,
        format: 'VOICE',
        mediaId: voiceMediaId,
        consentMedia: true,
      }).expect(200);
      testimonyId = res.body.testimony.id;
      const stored = await prisma.testimony.findUniqueOrThrow({
        where: { id: testimonyId },
      });
      expect(stored).toMatchObject({
        format: 'VOICE',
        anonymous: false,
        text: '',
        listenedPercent: 100,
      });
      expect(stored.mediaConsentAt).toBeInstanceOf(Date);
      expect(
        Math.abs(stored.mediaConsentAt!.getTime() - Date.now()),
      ).toBeLessThan(60_000);

      // le fidèle retrouve son témoignage
      const mine = await api()
        .get(`/api/v1/teachings/${single}/impact`)
        .set(bearer(tok('h')))
        .expect(200);
      expect(mine.body.mine.testimony).toMatchObject({
        format: 'VOICE',
        media: { format: 'VOICE', status: 'READY', durationSec: 3 },
      });

      // l'église écoute avant de valider
      const list = await api()
        .get(`/api/v1/organizations/${org.id}/testimonies`)
        .set(bearer(pastor))
        .expect(200);
      const item = list.body.items.find(
        (i: { id: string }) => i.id === testimonyId,
      );
      expect(item.media).toMatchObject({
        format: 'VOICE',
        status: 'READY',
        durationSec: 3,
      });
      expect(item.media.url).toMatch(/^https?:\/\//);
      expect(item).toMatchObject({
        listenedPercent: 100,
        attendedService: false,
      });
      expect(item.mediaConsentAt).toBeTruthy();

      // invisible tant qu'il n'est pas publié
      expect(
        (
          await api().get(`/api/v1/teachings/${single}/testimonies`).expect(200)
        ).body.items.some((i: { id: string }) => i.id === testimonyId),
      ).toBe(false);
      await api()
        .patch(`/api/v1/testimonies/${testimonyId}/moderation`)
        .set(bearer(pastor))
        .send({ action: 'approve' })
        .expect(200);
      const pub = await api()
        .get(`/api/v1/teachings/${single}/testimonies`)
        .expect(200);
      const shown = pub.body.items.find(
        (i: { id: string }) => i.id === testimonyId,
      );
      expect(shown).toMatchObject({
        format: 'VOICE',
        anonymous: false,
        author: { displayName: 'Hugo' },
        media: { format: 'VOICE', durationSec: 3 },
      });
      expect(shown.media.url).toMatch(/^https?:\/\//);
      // la note vocale n'apparaît pas dans la médiathèque de l'église
      const library = await api()
        .get(`/api/v1/organizations/${org.id}/media`)
        .set(bearer(pastor))
        .expect(200);
      expect(JSON.stringify(library.body)).not.toContain(voiceMediaId);
    });

    it('un fichier déjà joint ne peut pas servir deux fois', async () => {
      await react('a', single, {
        reasons: REASONS,
        format: 'VOICE',
        mediaId: voiceMediaId,
        consentMedia: true,
        attendedService: true,
      }).expect(404);
    });

    it('retirer son témoignage supprime aussi le fichier', async () => {
      await react('h', single, { reasons: REASONS, testimony: null }).expect(
        200,
      );
      expect(
        await prisma.mediaFile.findUnique({ where: { id: voiceMediaId } }),
      ).toBeNull();
    });
  });

  describe('Vidéo verticale', () => {
    let videoMediaId: string;

    it('durée dépassée refusée (90 s), format respecté', async () => {
      const res = await upload(
        'h',
        'VIDEO',
        files.videoLong,
        'video/mp4',
      ).expect(400);
      expect(res.body.message).toMatch(/90 secondes/);
      const en = await upload(
        'h',
        'VIDEO',
        files.videoLong,
        'video/mp4',
        'en',
      ).expect(400);
      expect(en.body.message).toBe(
        'Your video is longer than 90 seconds. Shorten it and try again.',
      );
      await upload('h', 'VIDEO', files.voice, 'audio/mp4').expect(400);
    });

    it('vidéo valide : compressée, consentement obligatoire, pas d’anonymat, lue par l’église', async () => {
      const up = await upload('h', 'VIDEO', files.video, 'video/mp4').expect(
        201,
      );
      videoMediaId = up.body.id;
      expect(up.body).toMatchObject({ format: 'VIDEO', durationSec: 3 });
      await processor.whenIdle();
      const body = { reasons: REASONS, format: 'VIDEO', mediaId: videoMediaId };
      await react('h', single, body).expect(400); // consentement
      await react('h', single, {
        ...body,
        consentMedia: true,
        anonymous: true,
      }).expect(400);
      const ok = await react('h', single, {
        ...body,
        consentMedia: true,
      }).expect(200);
      const list = await api()
        .get(`/api/v1/organizations/${org.id}/testimonies`)
        .set(bearer(pastor))
        .expect(200);
      const item = list.body.items.find(
        (i: { id: string }) => i.id === ok.body.testimony.id,
      );
      expect(item.format).toBe('VIDEO');
      expect(item.media).toMatchObject({ format: 'VIDEO', status: 'READY' });
      expect(item.media.url).toMatch(/^https?:\/\//);
      const db = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: videoMediaId },
      });
      expect(db.videoPath).toBeTruthy();
      expect(db.hlsStatus).toBeNull();
    });

    it('l’anonymat reste possible pour un témoignage écrit', async () => {
      await react('h', single, {
        reasons: REASONS,
        testimony: TEXT,
        anonymous: true,
      }).expect(200);
      const t = await prisma.testimony.findFirstOrThrow({
        where: { userId: users.h.id, teachingId: single },
      });
      expect(t).toMatchObject({
        format: 'TEXT',
        anonymous: true,
        mediaId: null,
      });
      // et le fichier vidéo précédent est supprimé quand on repasse à l'écrit
      expect(
        await prisma.mediaFile.findUnique({ where: { id: videoMediaId } }),
      ).toBeNull();
    });
  });

  describe('Messages en anglais', () => {
    it('droit de témoigner refusé', async () => {
      const res = await react(
        'g',
        single,
        { reasons: REASONS, testimony: TEXT },
        'en',
      ).expect(403);
      expect(res.body.message).toBe(
        'Listen to at least 80% of this message to share a testimony, or tell us you were at the service.',
      );
    });
  });
});

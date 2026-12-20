import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PushAutoService } from '../src/push/push-auto.service';
import { createTestApp, loginSuperAdmin, randomCiPhone } from './helpers';

// Les envois automatiques de notifications sont éteints en test : on les allume pour ce fichier
process.env.PUSH_AUTO_ENABLED = 'true';

/**
 * Chaîne d'un serviteur de Dieu : création paresseuse au premier envoi (sans rôle de branche),
 * limites de durée par pays, publication depuis l'app, visibilité selon le statut du profil,
 * invisibilité comme église, présentation `servant`, notifications, signalement, suppression de
 * compte. Base de test persistante : tout ce que ce fichier crée est supprimé à la fin.
 */
describe('Chaîne du serviteur (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let processor: MediaProcessorService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Chn${Date.now().toString(36)}`;
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-channel-test-'));
  const f = (name: string) => join(dir, name);

  let superAdmin: string;
  let countryId: string;
  let originalLimits: { audio: number; video: number };
  let prophete: { id: string; slug: string };
  const users: Record<string, { id: string; token: string; local: string }> =
    {};
  const userIds: string[] = [];
  const orgIds: string[] = [];
  const profiles: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  const campaignTitles: string[] = [];
  const t = (k: string) => users[k].token;

  const makeUser = async (key: string, firstName: string, lastName: string) => {
    const local = randomCiPhone();
    const u = await prisma.user.create({
      data: { phone: `+225${local}`, firstName, lastName, countryId },
    });
    userIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken, local };
  };

  const ffmpeg = (...args: string[]) =>
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
  const makeAudio = (name: string, seconds: number) =>
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      String(seconds),
      '-c:a',
      'libmp3lame',
      '-b:a',
      '8k',
      f(name),
    );
  const makeVideo = (name: string, seconds: number) =>
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x120:rate=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=8000:cl=mono',
      '-t',
      String(seconds),
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-b:a',
      '16k',
      '-shortest',
      f(name),
    );

  const upload = (key: string, kind: string, path: string) =>
    api()
      .post('/api/v1/me/servant/media')
      .set(bearer(t(key)))
      .field('kind', kind)
      .attach('file', path);

  const setStatus = (key: string, body: Record<string, unknown>) =>
    api()
      .patch(`/api/v1/admin/servants/${profiles[key]}/status`)
      .set(bearer(superAdmin))
      .send(body);

  const becomeServant = async (key: string, displayName: string) => {
    const res = await api()
      .post('/api/v1/me/servant')
      .set(bearer(t(key)))
      .send({
        typeId: prophete.id,
        displayName,
        bio: 'Ministère de délivrance et d’évangélisation.',
        city: 'Abidjan',
        noChurch: true,
      })
      .expect(201);
    profiles[key] = res.body.id as string;
    slugs[key] = res.body.slug as string;
    await api()
      .post('/api/v1/me/servant/kyc')
      .set(bearer(t(key)))
      .field('fullName', `Nom ${key} Complet`)
      .field('idType', 'CNI')
      .field('idNumber', 'CI0099887766')
      .attach('selfie', f('selfie.jpg'))
      .expect(200);
    await setStatus(key, { status: 'VERIFIED' }).expect(200);
  };

  /** Envoie un fichier et attend la fin de sa conversion. */
  const uploadReady = async (key: string, kind: string, path: string) => {
    const res = await upload(key, kind, path).expect(201);
    await processor.whenIdle();
    return res.body.id as string;
  };

  /** Envoie un fichier SANS lancer sa conversion (il reste « en traitement »). */
  const uploadPending = async (key: string, kind: string, path: string) => {
    const spy = jest.spyOn(processor, 'enqueue').mockImplementation(() => {});
    try {
      const res = await upload(key, kind, path).expect(201);
      return res.body.id as string;
    } finally {
      spy.mockRestore();
    }
  };

  const createTeaching = (key: string, body: Record<string, unknown>) =>
    api()
      .post('/api/v1/me/servant/teachings')
      .set(bearer(t(key)))
      .send({
        title: `Message ${tag}`,
        language: 'fr',
        publish: true,
        ...body,
      });

  const publicTeaching = (id: string, token?: string) =>
    api()
      .get(`/api/v1/catalog/teachings/${id}`)
      .set(token ? bearer(token) : {});

  const setLimits = (audio: number, video: number) =>
    prisma.country.update({
      where: { id: countryId },
      data: { servantAudioMaxMinutes: audio, servantVideoMaxMinutes: video },
    });

  const channelOf = async (key: string) =>
    (
      await prisma.servantProfile.findUniqueOrThrow({
        where: { id: profiles[key] },
        select: { channelOrganizationId: true },
      })
    ).channelOrganizationId;

  let jeanOrg: string;
  let shortId: string; // média prêt de jean
  let podcastId: string;
  let t1: string; // 1er enseignement de jean (podcast, épisode 1)
  let t2: string; // 2e (même podcast, épisode 2)
  let sharedCode: string;
  let adminBefore: { verified: number; communications: number };

  const adminCounts = async () => {
    const pending = await api()
      .get('/api/v1/admin/stats/pending')
      .set(bearer(superAdmin))
      .expect(200);
    const audience = await api()
      .post('/api/v1/admin/communications/audience')
      .set(bearer(superAdmin))
      .send({ audience: { mode: 'all' } })
      .expect(200);
    return {
      verified: (pending.body.organizationsByStatus.VERIFIED +
        pending.body.organizationsByStatus.SUSPENDED) as number,
      communications: audience.body.organizations as number,
    };
  };

  beforeAll(async () => {
    makeAudio('short.mp3', 3);
    makeAudio('mid.mp3', 10);
    makeAudio('long.mp3', 65);
    makeVideo('video.mp4', 3);
    makeVideo('longvideo.mp4', 65);
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x480',
      '-frames:v',
      '1',
      f('selfie.jpg'),
    );
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=400x400',
      '-frames:v',
      '1',
      f('cover.jpg'),
    );
    app = await createTestApp();
    prisma = app.get(PrismaService);
    processor = app.get(MediaProcessorService);
    superAdmin = await loginSuperAdmin(app);
    const country = await prisma.country.findUniqueOrThrow({
      where: { iso2: 'CI' },
    });
    countryId = country.id;
    originalLimits = {
      audio: country.servantAudioMaxMinutes,
      video: country.servantVideoMaxMinutes,
    };
    prophete = await prisma.servantType.findUniqueOrThrow({
      where: { slug: 'prophete' },
    });
    for (const [key, first, last] of [
      ['jean', 'Jean', 'Kouassi'],
      ['marie', 'Marie', 'Yao'],
      ['paul', 'Paul', 'Suppr'],
      ['luc', 'Luc', 'Renomme'],
      ['pend', 'Anne', 'Attente'],
      ['fidele', 'Eve', 'Fidele'],
      ['autre', 'Ali', 'Autre'],
      ['leader', 'David', 'Pasteur'],
    ]) {
      await makeUser(key, first, `${last}${tag}`);
    }
    // Le fidèle peut recevoir des notifications
    await prisma.pushDevice.create({
      data: {
        userId: users.fidele.id,
        token: `tok-${tag}-fidele`,
        platform: 'ANDROID',
        locale: 'fr',
      },
    });
    // Photo du serviteur : le selfie du compte (avatar)
    const avatar = await prisma.mediaFile.create({
      data: {
        kind: 'IMAGE',
        uploadedById: users.jean.id,
        originalName: 'avatar.jpg',
        originalPath: `avatars/${tag}/avatar.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 4,
        status: 'READY',
      },
    });
    await prisma.user.update({
      where: { id: users.jean.id },
      data: { avatarMediaId: avatar.id },
    });
    await becomeServant('jean', `Prophète Jean ${tag}`);
    await becomeServant('marie', `Prophète Marie ${tag}`);
    await becomeServant('paul', `Prophète Paul ${tag}`);
    await becomeServant('luc', `Prophète Luc ${tag}`);
    // Une demande qui reste en attente
    const pend = await api()
      .post('/api/v1/me/servant')
      .set(bearer(t('pend')))
      .send({
        typeId: prophete.id,
        displayName: `Prophète Anne ${tag}`,
        bio: 'Ministère de délivrance et d’évangélisation.',
        city: 'Abidjan',
        noChurch: true,
      })
      .expect(201);
    profiles.pend = pend.body.id as string;
    adminBefore = await adminCounts();
  }, 120_000);

  afterAll(async () => {
    try {
      await setLimits(originalLimits.audio, originalLimits.video);
      const channels = (
        await prisma.organization.findMany({
          where: { createdById: { in: userIds }, kind: 'SERVANT_CHANNEL' },
          select: { id: true },
        })
      ).map((o) => o.id);
      const allOrgs = [...new Set([...channels, ...orgIds])];
      const inOrg = { branch: { organizationId: { in: allOrgs } } };
      const teachings = {
        teaching: inOrg,
      };
      await prisma.pushCampaign.deleteMany({
        where: { title: { contains: tag } },
      });
      await prisma.pushDevice.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.updateMany({
        where: { id: { in: userIds } },
        data: { avatarMediaId: null },
      });
      await prisma.teachingReport.deleteMany({ where: teachings });
      await prisma.comment.deleteMany({ where: teachings });
      await prisma.like.deleteMany({ where: teachings });
      await prisma.qualifiedListen.deleteMany({ where: teachings });
      await prisma.share.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.teaching.deleteMany({ where: inOrg });
      await prisma.series.deleteMany({ where: inOrg });
      await prisma.mediaFile.deleteMany({
        where: {
          OR: [
            { organizationId: { in: allOrgs } },
            { uploadedById: { in: userIds } },
          ],
        },
      });
      await prisma.servantProfile.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.branchRole.deleteMany({
        where: { branch: { organizationId: { in: allOrgs } } },
      });
      await prisma.branch.deleteMany({
        where: { organizationId: { in: allOrgs } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: allOrgs } } });
      await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await app.close();
    }
  }, 60_000);

  describe('Création de la chaîne', () => {
    it('un profil non validé ne peut ni envoyer ni publier (403) et le sait', async () => {
      const res = await upload('pend', 'AUDIO', f('short.mp3')).expect(403);
      expect(res.body.message).toMatch(/en cours de vérification/);
      await createTeaching('pend', {
        mediaId: '00000000-0000-4000-8000-000000000000',
      }).expect(403);
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('pend')))
        .expect(200);
      expect(ch.body).toMatchObject({
        canPublish: false,
        reason: 'PENDING',
        stats: { followers: 0, teachings: 0, series: 0, podcasts: 0 },
      });
      // Pas de profil du tout : 404
      await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('fidele')))
        .expect(404);
      // Aucune chaîne n'a été créée
      expect(await channelOf('pend')).toBeNull();
    });

    it('avant le premier envoi : peut publier, limites du pays, pas de chaîne', async () => {
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body).toMatchObject({
        canPublish: true,
        reason: null,
        limits: {
          audioMaxSec: originalLimits.audio * 60,
          videoMaxSec: originalLimits.video * 60,
          maxBytes: { audio: 300 * 1024 * 1024, video: 1024 * 1024 * 1024 },
        },
        stats: {
          followers: 0,
          listens: 0,
          teachings: 0,
          series: 0,
          podcasts: 0,
        },
      });
      expect(await channelOf('jean')).toBeNull();
    });

    it('deux envois simultanés ne créent qu’une chaîne, sans rôle pour le serviteur', async () => {
      const [a, b] = await Promise.all([
        upload('jean', 'AUDIO', f('short.mp3')),
        upload('jean', 'AUDIO', f('short.mp3')),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      await processor.whenIdle();
      jeanOrg = (await channelOf('jean'))!;
      expect(jeanOrg).toBeTruthy();
      const orgs = await prisma.organization.findMany({
        where: { kind: 'SERVANT_CHANNEL', createdById: users.jean.id },
        include: { branches: true },
      });
      expect(orgs).toHaveLength(1);
      expect(orgs[0]).toMatchObject({
        id: jeanOrg,
        slug: `servant-${profiles.jean}`,
        name: `Prophète Jean ${tag}`,
        verificationStatus: 'VERIFIED',
        subtitlesAutoPublish: true,
      });
      expect(orgs[0].branches).toHaveLength(1);
      expect(
        await prisma.branchRole.count({ where: { userId: users.jean.id } }),
      ).toBe(0);
      shortId = a.body.id as string;
      expect(a.body).toMatchObject({ kind: 'AUDIO', status: 'PROCESSING' });
      const done = await api()
        .get(`/api/v1/me/servant/media/${shortId}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(done.body).toMatchObject({ status: 'READY', error: null });
      expect(done.body.durationSec).toBeGreaterThanOrEqual(2);
      // Le fichier d'un autre serviteur n'est pas lisible
      await api()
        .get(`/api/v1/me/servant/media/${shortId}`)
        .set(bearer(t('marie')))
        .expect(404);
    });

    it('un type de fichier non admis, un fichier absent ou un faux contenu sont refusés', async () => {
      await api()
        .post('/api/v1/me/servant/media')
        .set(bearer(t('jean')))
        .field('kind', 'DOCUMENT')
        .attach('file', f('short.mp3'))
        .expect(400);
      await api()
        .post('/api/v1/me/servant/media')
        .set(bearer(t('jean')))
        .field('kind', 'AUDIO')
        .expect(400);
      await api()
        .post('/api/v1/me/servant/media')
        .set(bearer(t('jean')))
        .field('kind', 'IMAGE')
        .attach('file', f('short.mp3'), { contentType: 'image/jpeg' })
        .expect(400);
    });

    it('la chaîne n’apparaît pas comme une église (annuaire, page, suivi, pasteurs, console SA)', async () => {
      const list = await api().get('/api/v1/catalog/organizations').expect(200);
      expect(JSON.stringify(list.body)).not.toContain(jeanOrg);
      const search = await api()
        .get(`/api/v1/catalog/organizations?search=${tag}`)
        .expect(200);
      expect(search.body.items).toHaveLength(0);
      await api()
        .get(`/api/v1/catalog/organizations/servant-${profiles.jean}`)
        .expect(404);
      await api()
        .put(`/api/v1/me/follows/organizations/${jeanOrg}`)
        .set(bearer(t('fidele')))
        .expect(404);
      await api().get(`/api/v1/catalog/preachers/${users.jean.id}`).expect(404);
      const preachers = await api()
        .get(`/api/v1/catalog/preachers?search=Kouassi${tag}`)
        .expect(200);
      expect(preachers.body.items).toHaveLength(0);
      const admin = await api()
        .get(`/api/v1/admin/organizations?search=${tag}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(admin.body.items).toHaveLength(0);
      await api()
        .patch(`/api/v1/admin/organizations/${jeanOrg}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', note: 'Test' })
        .expect(409);
      await api()
        .patch(`/api/v1/admin/organizations/${jeanOrg}`)
        .set(bearer(superAdmin))
        .send({ acronym: 'XYZ' })
        .expect(409);
      // Compteurs et audience de la console : inchangés
      expect(await adminCounts()).toEqual(adminBefore);
    });

    it('le serviteur n’a pas d’église : preachingChurch reste vide et il garde son profil', async () => {
      const me = await api()
        .get('/api/v1/me/servant')
        .set(bearer(t('jean')))
        .expect(200);
      expect(me.body.status).toBe('VERIFIED');
      const el = await api()
        .get('/api/v1/me/servant/eligibility')
        .set(bearer(t('jean')))
        .expect(200);
      expect(JSON.stringify(el.body)).not.toContain(jeanOrg);
      const auth = await api()
        .get('/api/v1/auth/me')
        .set(bearer(t('jean')))
        .expect(200);
      expect(JSON.stringify(auth.body)).not.toContain(jeanOrg);
    });
  });

  describe('Limites de durée', () => {
    afterAll(async () => {
      await setLimits(originalLimits.audio, originalLimits.video);
    });

    it('le réglage du pays se modifie et se valide (audio 1-240, vidéo 1-120)', async () => {
      const auth = bearer(superAdmin);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(auth)
        .send({ servantAudioMaxMinutes: 0 })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(auth)
        .send({ servantAudioMaxMinutes: 241 })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(auth)
        .send({ servantVideoMaxMinutes: 121 })
        .expect(400);
      const ok = await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(auth)
        .send({ servantAudioMaxMinutes: 1, servantVideoMaxMinutes: 1 })
        .expect(200);
      expect(ok.body).toMatchObject({
        servantAudioMaxMinutes: 1,
        servantVideoMaxMinutes: 1,
      });
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body.limits).toMatchObject({
        audioMaxSec: 60,
        videoMaxSec: 60,
      });
    });

    it('un audio ou une vidéo trop longs sont refusés avant tout stockage (400)', async () => {
      const before = await prisma.mediaFile.count({
        where: { organizationId: jeanOrg },
      });
      const a = await upload('jean', 'AUDIO', f('long.mp3')).expect(400);
      expect(a.body.message).toBe('Votre audio dépasse 1 minute.');
      const v = await upload('jean', 'VIDEO', f('longvideo.mp4')).expect(400);
      expect(v.body.message).toBe('Votre vidéo dépasse 1 minute.');
      expect(
        await prisma.mediaFile.count({ where: { organizationId: jeanOrg } }),
      ).toBe(before);
      const en = await api()
        .post('/api/v1/me/servant/media?lang=en')
        .set(bearer(t('jean')))
        .field('kind', 'AUDIO')
        .attach('file', f('long.mp3'))
        .expect(400);
      expect(en.body.message).toBe('Your audio is longer than 1 minute.');
    });

    it('un fichier dans la limite est accepté et porte sa durée maximale', async () => {
      const id = await uploadReady('jean', 'AUDIO', f('mid.mp3'));
      const row = await prisma.mediaFile.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ status: 'READY', maxDurationSec: 60 });
      expect(row.durationSec).toBeGreaterThanOrEqual(9);
    });

    it('la durée est recontrôlée après conversion : au-delà de la limite + 5 s, le fichier échoue', async () => {
      const id = await uploadPending('jean', 'AUDIO', f('mid.mp3'));
      // La limite du pays a baissé entre-temps : 10 s mesurées > 1 s + 5 s
      await prisma.mediaFile.update({
        where: { id },
        data: { maxDurationSec: 1 },
      });
      processor.enqueue(id);
      await processor.whenIdle();
      const res = await api()
        .get(`/api/v1/me/servant/media/${id}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'FAILED',
        error: 'Durée maximale dépassée',
      });
      // Un fichier en échec ne peut pas être publié
      await createTeaching('jean', { mediaId: id }).expect(400);
    });

    it('la limite d’une vidéo s’applique aussi, et la remise du réglage est prise en compte', async () => {
      await setLimits(originalLimits.audio, originalLimits.video);
      const id = await uploadReady('jean', 'VIDEO', f('video.mp4'));
      const row = await prisma.mediaFile.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({
        status: 'READY',
        maxDurationSec: originalLimits.video * 60,
      });
      await prisma.mediaFile.delete({ where: { id } });
    });
  });

  describe('Publication', () => {
    it('publier avec un fichier en traitement : publié mais invisible, visible dès qu’il est prêt', async () => {
      const mediaId = await uploadPending('jean', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('jean', {
        mediaId,
        title: `Le chemin ${tag}`,
        description: 'Une série sur la foi',
        newSeries: { type: 'PODCAST', title: `Podcast ${tag}` },
      }).expect(201);
      t1 = res.body.id as string;
      expect(res.body).toMatchObject({
        status: 'PUBLISHED',
        visibility: 'PROCESSING',
        isPubliclyVisible: false,
        episodeNumber: 1,
        series: { type: 'PODCAST', title: `Podcast ${tag}` },
        media: { status: 'PROCESSING' },
      });
      podcastId = res.body.series.id as string;
      await publicTeaching(t1).expect(404);
      processor.enqueue(mediaId);
      await processor.whenIdle();
      const pub = await publicTeaching(t1).expect(200);
      expect(pub.body.title).toBe(`Le chemin ${tag}`);
      const mine = await api()
        .get(`/api/v1/me/servant/teachings/${t1}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(mine.body).toMatchObject({
        visibility: 'VISIBLE',
        isPubliclyVisible: true,
      });
      const row = await prisma.teaching.findUniqueOrThrow({
        where: { id: t1 },
      });
      expect(row).toMatchObject({
        preacherId: users.jean.id,
        createdById: users.jean.id,
      });
      expect(row.publishedAt).not.toBeNull();
    });

    it('épisode suivant : numéro max + 1 ; brouillon puis publication', async () => {
      const m2 = await uploadReady('jean', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('jean', {
        mediaId: m2,
        title: `Deuxième ${tag}`,
        seriesId: podcastId,
        publish: true,
        themeIds: [],
      }).expect(201);
      t2 = res.body.id as string;
      expect(res.body.episodeNumber).toBe(2);
      const m3 = await uploadReady('jean', 'AUDIO', f('short.mp3'));
      const draft = await createTeaching('jean', {
        mediaId: m3,
        title: `Brouillon ${tag}`,
        seriesId: podcastId,
        publish: false,
      }).expect(201);
      expect(draft.body).toMatchObject({
        status: 'DRAFT',
        visibility: 'DRAFT',
        episodeNumber: 3,
        publishedAt: null,
      });
      await publicTeaching(draft.body.id as string).expect(404);
      // Un fichier ne sert qu'à un seul enseignement
      await createTeaching('jean', { mediaId: m3 }).expect(400);
      const pub = await api()
        .post(`/api/v1/me/servant/teachings/${draft.body.id}/publish`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(pub.body).toMatchObject({
        status: 'PUBLISHED',
        visibility: 'VISIBLE',
      });
      // Série ET nouvelle série : refusé
      await createTeaching('jean', {
        mediaId: await uploadReady('jean', 'AUDIO', f('short.mp3')),
        seriesId: podcastId,
        newSeries: { type: 'SERIES', title: 'Double' },
      }).expect(400);
    });

    it('série créée à la volée, pochette, liste filtrée et statistiques', async () => {
      const cover = await uploadReady('jean', 'IMAGE', f('cover.jpg'));
      const media = await uploadReady('jean', 'VIDEO', f('video.mp4'));
      const res = await createTeaching('jean', {
        mediaId: media,
        coverId: cover,
        title: `Vidéo ${tag}`,
        newSeries: { type: 'SERIES', title: `Série ${tag}`, coverId: cover },
      }).expect(201);
      expect(res.body).toMatchObject({
        episodeNumber: 1,
        series: { type: 'SERIES' },
        media: { kind: 'VIDEO' },
        coverId: cover,
      });
      expect(res.body.coverUrl).toBeTruthy();
      const videos = await api()
        .get('/api/v1/me/servant/teachings?type=VIDEO')
        .set(bearer(t('jean')))
        .expect(200);
      expect(videos.body.total).toBe(1);
      const drafts = await api()
        .get('/api/v1/me/servant/teachings?status=DRAFT')
        .set(bearer(t('jean')))
        .expect(200);
      expect(drafts.body.total).toBe(0);
      const series = await api()
        .get('/api/v1/me/servant/series')
        .set(bearer(t('jean')))
        .expect(200);
      expect(series.body).toHaveLength(2);
      const podcasts = await api()
        .get('/api/v1/me/servant/series?type=PODCAST')
        .set(bearer(t('jean')))
        .expect(200);
      expect(podcasts.body).toEqual([
        expect.objectContaining({
          id: podcastId,
          type: 'PODCAST',
          teachingCount: 3,
          publishedCount: 3,
          nextEpisodeNumber: 4,
        }),
      ]);
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body.stats).toMatchObject({
        teachings: 4,
        series: 1,
        podcasts: 1,
      });
      // Une image qui n'est pas ma pochette / un fichier d'un autre serviteur : refusé
      const otherMedia = await uploadReady('marie', 'AUDIO', f('short.mp3'));
      await createTeaching('jean', { mediaId: otherMedia }).expect(400);
    });

    it('un serviteur ne touche pas aux contenus d’un autre', async () => {
      await api()
        .get(`/api/v1/me/servant/teachings/${t1}`)
        .set(bearer(t('marie')))
        .expect(404);
      await api()
        .patch(`/api/v1/me/servant/teachings/${t1}`)
        .set(bearer(t('marie')))
        .send({ title: 'Piraté' })
        .expect(404);
      await api()
        .post(`/api/v1/me/servant/teachings/${t1}/archive`)
        .set(bearer(t('marie')))
        .expect(404);
      await api()
        .patch(`/api/v1/me/servant/series/${podcastId}`)
        .set(bearer(t('marie')))
        .send({ title: 'Piraté' })
        .expect(404);
      await api()
        .get('/api/v1/me/servant/teachings')
        .set(bearer(t('fidele')))
        .expect(404);
    });

    it('modifier, retirer, republier, supprimer (brouillon seulement)', async () => {
      const upd = await api()
        .patch(`/api/v1/me/servant/teachings/${t2}`)
        .set(bearer(t('jean')))
        .send({ title: `Deuxième bis ${tag}`, commentsEnabled: true })
        .expect(200);
      expect(upd.body.title).toBe(`Deuxième bis ${tag}`);
      await api()
        .delete(`/api/v1/me/servant/teachings/${t2}`)
        .set(bearer(t('jean')))
        .expect(400);
      const arch = await api()
        .post(`/api/v1/me/servant/teachings/${t2}/archive`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(arch.body).toMatchObject({
        status: 'ARCHIVED',
        visibility: 'ARCHIVED',
      });
      await publicTeaching(t2).expect(404);
      await api()
        .post(`/api/v1/me/servant/teachings/${t2}/archive`)
        .set(bearer(t('jean')))
        .expect(400);
      await api()
        .post(`/api/v1/me/servant/teachings/${t2}/publish`)
        .set(bearer(t('jean')))
        .expect(200);
      await publicTeaching(t2).expect(200);
      // Brouillon supprimé : ses fichiers partent avec lui
      const m = await uploadReady('jean', 'AUDIO', f('short.mp3'));
      const d = await createTeaching('jean', {
        mediaId: m,
        publish: false,
      }).expect(201);
      await api()
        .delete(`/api/v1/me/servant/teachings/${d.body.id}`)
        .set(bearer(t('jean')))
        .expect(204);
      expect(await prisma.mediaFile.count({ where: { id: m } })).toBe(0);
    });

    it('séries et podcasts : créer, modifier, supprimer seulement si vide', async () => {
      const created = await api()
        .post('/api/v1/me/servant/series')
        .set(bearer(t('jean')))
        .send({ type: 'PODCAST', title: `Vide ${tag}` })
        .expect(201);
      expect(created.body).toMatchObject({
        type: 'PODCAST',
        teachingCount: 0,
        nextEpisodeNumber: 1,
      });
      const upd = await api()
        .patch(`/api/v1/me/servant/series/${created.body.id}`)
        .set(bearer(t('jean')))
        .send({ title: `Vide bis ${tag}`, description: 'Courte' })
        .expect(200);
      expect(upd.body).toMatchObject({
        title: `Vide bis ${tag}`,
        description: 'Courte',
      });
      await api()
        .delete(`/api/v1/me/servant/series/${created.body.id}`)
        .set(bearer(t('jean')))
        .expect(204);
      await api()
        .delete(`/api/v1/me/servant/series/${podcastId}`)
        .set(bearer(t('jean')))
        .expect(400);
      // Validation des corps
      await api()
        .post('/api/v1/me/servant/series')
        .set(bearer(t('jean')))
        .send({ title: 'x' })
        .expect(400);
      await createTeaching('jean', { mediaId: 'pas-un-uuid' }).expect(400);
      await createTeaching('jean', {
        mediaId: shortId,
        publish: undefined,
      }).expect(400);
    });

    it('assistant série : épisodes en brouillon, nouvel ordre, puis tout publier d’un coup', async () => {
      const created = await api()
        .post('/api/v1/me/servant/series')
        .set(bearer(t('jean')))
        .send({
          type: 'SERIES',
          title: `Lot ${tag}`,
          description: 'Trois épisodes',
        })
        .expect(201);
      const sid = created.body.id as string;
      const ids: string[] = [];
      const mediaIds: string[] = [];
      for (const n of [1, 2, 3]) {
        const mediaId = await uploadReady('jean', 'AUDIO', f('short.mp3'));
        mediaIds.push(mediaId);
        const res = await createTeaching('jean', {
          mediaId,
          title: `Épisode ${n} ${tag}`,
          description: `Description ${n}`,
          seriesId: sid,
          publish: false,
        }).expect(201);
        ids.push(res.body.id as string);
      }
      const url = `/api/v1/me/servant/series/${sid}`;
      // Liste incomplète ou étrangère : refusée
      await api()
        .patch(`${url}/episodes`)
        .set(bearer(t('jean')))
        .send({ teachingIds: ids.slice(0, 2) })
        .expect(400);
      await api()
        .patch(`${url}/episodes`)
        .set(bearer(t('jean')))
        .send({ teachingIds: [ids[0], ids[1], t1] })
        .expect(400);
      await api()
        .patch(
          '/api/v1/me/servant/series/00000000-0000-4000-8000-000000000000/episodes',
        )
        .set(bearer(t('jean')))
        .send({ teachingIds: ids })
        .expect(404);
      const reversed = [...ids].reverse();
      await api()
        .patch(`${url}/episodes`)
        .set(bearer(t('jean')))
        .send({ teachingIds: reversed })
        .expect(200);
      const rows = await prisma.teaching.findMany({
        where: { seriesId: sid },
        select: { id: true, episodeNumber: true },
      });
      for (const r of rows) {
        expect(r.episodeNumber).toBe(reversed.indexOf(r.id) + 1);
      }
      // Un épisode publié hors série ne peut pas passer par cette route
      await api()
        .post(`${url}/publish`)
        .set(bearer(t('jean')))
        .send({ teachingIds: [t1] })
        .expect(400);
      // Un fichier en échec bloque la publication de toute la série
      await prisma.mediaFile.update({
        where: { id: mediaIds[1] },
        data: { status: 'FAILED' },
      });
      await api()
        .post(`${url}/publish`)
        .set(bearer(t('jean')))
        .send({})
        .expect(400);
      await prisma.mediaFile.update({
        where: { id: mediaIds[1] },
        data: { status: 'READY' },
      });
      // Publier seulement le premier, puis tous les autres
      const one = await api()
        .post(`${url}/publish`)
        .set(bearer(t('jean')))
        .send({ teachingIds: [ids[0]] })
        .expect(200);
      expect(one.body).toMatchObject({ published: 1 });
      const all = await api()
        .post(`${url}/publish`)
        .set(bearer(t('jean')))
        .send({})
        .expect(200);
      expect(all.body).toMatchObject({ seriesId: sid, published: 2 });
      await publicTeaching(ids[2]).expect(200);
      // Plus aucun brouillon : 400
      await api()
        .post(`${url}/publish`)
        .set(bearer(t('jean')))
        .send({})
        .expect(400);
      // Nettoyage : les tests suivants comptent les messages de la chaîne
      await prisma.teaching.deleteMany({ where: { seriesId: sid } });
      await prisma.series.delete({ where: { id: sid } });
      await prisma.mediaFile.deleteMany({ where: { id: { in: mediaIds } } });
    });
  });

  describe('Présentation côté fidèles', () => {
    it('le catalogue présente le serviteur (nom, photo, type) à la place de l’église', async () => {
      const res = await publicTeaching(t1).expect(200);
      expect(res.body.servant).toEqual({
        id: profiles.jean,
        slug: slugs.jean,
        displayName: `Prophète Jean ${tag}`,
        photoUrl: expect.stringContaining('/files/'),
        type: expect.objectContaining({ slug: 'prophete', name: 'Prophète' }),
        verified: true,
      });
      // Versions installées : l'« église » et le prédicateur portent le nom et la photo du serviteur
      expect(res.body.branch.organization).toMatchObject({
        name: `Prophète Jean ${tag}`,
        logoUrl: res.body.servant.photoUrl,
      });
      expect(res.body.preacher).toMatchObject({
        name: `Prophète Jean ${tag}`,
        title: 'Prophète',
        avatarUrl: res.body.servant.photoUrl,
      });
      const list = await api()
        .get(`/api/v1/catalog/teachings?servantId=${profiles.jean}`)
        .expect(200);
      expect(list.body.total).toBe(4);
      expect(
        (list.body.items as { servant: { id: string } }[]).every(
          (i) => i.servant.id === profiles.jean,
        ),
      ).toBe(true);
      const none = await api()
        .get(`/api/v1/catalog/teachings?servantId=${profiles.marie}`)
        .expect(200);
      expect(none.body.total).toBe(0);
      const all = await api()
        .get(`/api/v1/catalog/teachings?search=${tag}`)
        .expect(200);
      expect(all.body.total).toBeGreaterThanOrEqual(4);
      const series = await api()
        .get(`/api/v1/catalog/series/${podcastId}`)
        .expect(200);
      expect(series.body.servant).toMatchObject({
        slug: slugs.jean,
        verified: true,
      });
      expect(series.body.branch.organization.name).toBe(`Prophète Jean ${tag}`);
    });

    it('la page du serviteur liste séries, podcasts et nombre d’enseignements', async () => {
      const res = await api().get(`/api/v1/servants/${slugs.jean}`).expect(200);
      expect(res.body.stats).toEqual({ followers: 0, teachings: 4 });
      expect(res.body.podcasts).toEqual([
        expect.objectContaining({
          id: podcastId,
          title: `Podcast ${tag}`,
          type: 'PODCAST',
          episodeCount: 3,
        }),
      ]);
      expect(res.body.series).toEqual([
        expect.objectContaining({
          title: `Série ${tag}`,
          type: 'SERIES',
          episodeCount: 1,
        }),
      ]);
      expect(res.body.series[0].coverUrl).toBeTruthy();
      // Sans contenu : listes vides
      const marie = await api()
        .get(`/api/v1/servants/${slugs.marie}`)
        .expect(200);
      expect(marie.body).toMatchObject({
        series: [],
        podcasts: [],
        stats: { teachings: 0 },
      });
    });

    it('le partage /s/<code> annonce le serviteur', async () => {
      const res = await api()
        .post(`/api/v1/catalog/teachings/${t1}/shares`)
        .set(bearer(t('fidele')))
        .send({ channel: 'whatsapp' })
        .expect(201);
      sharedCode = res.body.code as string;
      const json = await api().get(`/api/v1/share/${sharedCode}`).expect(200);
      expect(json.body.teaching.servant).toMatchObject({
        slug: slugs.jean,
        displayName: `Prophète Jean ${tag}`,
      });
      const html = await api().get(`/s/${sharedCode}`).expect(200);
      expect(html.text).toContain(`Prophète Jean ${tag}`);
    });

    it('les contenus de la chaîne n’apparaissent pas sur la page d’un pasteur', async () => {
      const res = await api()
        .get(`/api/v1/catalog/preachers?search=Jean`)
        .expect(200);
      expect(JSON.stringify(res.body)).not.toContain(users.jean.id);
    });
  });

  describe('Abonnés, notifications et compteurs', () => {
    it('un abonné du serviteur est notifié sous son nom ; un seul message → lien du message', async () => {
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
      const auto = app.get(PushAutoService);
      // Un seul nouvel enseignement : les précédents sont déjà notifiés
      await prisma.teaching.updateMany({
        where: { branch: { organizationId: jeanOrg } },
        data: { autoPushedAt: new Date() },
      });
      const m = await uploadReady('jean', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('jean', {
        mediaId: m,
        title: `Seul ${tag}`,
      }).expect(201);
      const id = res.body.id as string;
      await auto.scan(new Date(Date.now() + 10 * 60_000));
      const campaign = await prisma.pushCampaign.findFirstOrThrow({
        where: { filters: { path: ['itemIds'], array_contains: id } },
        include: { deliveries: true },
      });
      campaignTitles.push(campaign.title);
      expect(campaign).toMatchObject({
        title: `Nouveau message de Prophète Jean ${tag}`,
        route: `eclesify://app/t/${id}`,
      });
      expect(campaign.body).toContain(`Seul ${tag}`);
      expect(campaign.deliveries.map((d) => d.userId)).toEqual([
        users.fidele.id,
      ]);
    });

    it('plusieurs messages groupés : lien vers la page du serviteur', async () => {
      const auto = app.get(PushAutoService);
      await prisma.teaching.updateMany({
        where: { branch: { organizationId: jeanOrg } },
        data: { autoPushedAt: new Date() },
      });
      // Plafond quotidien du fidèle : on repart de zéro
      await prisma.pushDelivery.deleteMany({
        where: { userId: users.fidele.id },
      });
      const ids: string[] = [];
      for (const n of [1, 2]) {
        const m = await uploadReady('jean', 'AUDIO', f('short.mp3'));
        const res = await createTeaching('jean', {
          mediaId: m,
          title: `Groupe ${n} ${tag}`,
        }).expect(201);
        ids.push(res.body.id as string);
      }
      await auto.scan(new Date(Date.now() + 10 * 60_000));
      const campaign = await prisma.pushCampaign.findFirstOrThrow({
        where: { filters: { path: ['itemIds'], array_contains: ids[0] } },
        include: { deliveries: true },
      });
      expect(campaign.title).toBe(
        `2 nouveaux messages de Prophète Jean ${tag}`,
      );
      expect(campaign.route).toBe(`eclesify://app/servants/${slugs.jean}`);
      expect(campaign.deliveries.map((d) => d.userId)).toEqual([
        users.fidele.id,
      ]);
    });

    it('les écoutes et J’aime du propriétaire ne comptent pas', async () => {
      const listen = (key: string) =>
        api()
          .post(`/api/v1/catalog/teachings/${t1}/listens/qualify`)
          .set(bearer(t(key)))
          .send({ positionSec: 3 });
      await listen('jean').expect(200);
      await listen('fidele').expect(200);
      for (const key of ['jean', 'fidele']) {
        await api()
          .put(`/api/v1/me/likes/${t1}`)
          .set(bearer(t(key)))
          .expect(200);
      }
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body.stats.listens).toBe(1);
      expect(ch.body.stats.followers).toBe(1);
      const mine = await api()
        .get(`/api/v1/me/servant/teachings/${t1}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(mine.body.counts.listens).toBe(1);
      expect(mine.body.counts.likes).toBe(2); // J'aime : compte brut dans Mon espace
      const pub = await publicTeaching(t1, t('fidele')).expect(200);
      expect(pub.body.listenCount).toBe(1);
    });

    it('le propriétaire modère les commentaires de ses enseignements', async () => {
      const c = await api()
        .post(`/api/v1/teachings/${t1}/comments`)
        .set(bearer(t('fidele')))
        .send({ body: 'Merci pour ce message' })
        .expect(201);
      await api()
        .delete(`/api/v1/comments/${c.body.id}`)
        .set(bearer(t('autre')))
        .expect(403);
      await api()
        .delete(`/api/v1/comments/${c.body.id}`)
        .set(bearer(t('jean')))
        .expect(200);
    });
  });

  describe('Semences et prière', () => {
    it('aucune semence vers une chaîne (enseignement ou organisation) : 400', async () => {
      for (const body of [{ teachingId: t1 }, { organizationId: jeanOrg }]) {
        const res = await api()
          .post('/api/v1/seeds')
          .set(bearer(t('fidele')))
          .send({ amount: 1000, ...body })
          .expect(400);
        expect(res.body.message).toBe(
          'Les semences ne sont pas ouvertes pour ce contenu.',
        );
      }
    });

    it('demande de prière ou profil d’intercesseur vers une chaîne : 404', async () => {
      await api()
        .post('/api/v1/me/prayer-requests')
        .set(bearer(t('fidele')))
        .send({
          organizationId: jeanOrg,
          text: 'Priez pour moi, merci beaucoup.',
        })
        .expect(404);
      await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('fidele')))
        .send({
          displayName: `Eve ${tag}`,
          bio: 'Je prie volontiers',
          organizationId: jeanOrg,
        })
        .expect(404);
    });
  });

  describe('Visibilité selon le statut du profil', () => {
    const channelStatus = async (key: string) =>
      (
        await prisma.organization.findUniqueOrThrow({
          where: { id: (await channelOf(key))! },
        })
      ).verificationStatus;

    it('suspension par le Super Admin : contenus, page et partages masqués ; Mon espace en lecture seule', async () => {
      await setStatus('jean', {
        status: 'SUSPENDED',
        note: 'Contenu douteux',
      }).expect(200);
      expect(await channelStatus('jean')).toBe('SUSPENDED');
      await publicTeaching(t1).expect(404);
      await api().get(`/api/v1/servants/${slugs.jean}`).expect(404);
      await api().get(`/api/v1/share/${sharedCode}`).expect(404);
      await api().get(`/s/${sharedCode}`).expect(404);
      await api().get(`/api/v1/catalog/series/${podcastId}`).expect(404);
      const list = await api()
        .get(`/api/v1/catalog/teachings?servantId=${profiles.jean}`)
        .expect(200);
      expect(list.body.total).toBe(0);
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body).toMatchObject({ canPublish: false, reason: 'SUSPENDED' });
      const mine = await api()
        .get('/api/v1/me/servant/teachings')
        .set(bearer(t('jean')))
        .expect(200);
      expect(mine.body.total).toBeGreaterThan(0);
      expect(
        (mine.body.items as { status: string; visibility: string }[])
          .filter((i) => i.status === 'PUBLISHED')
          .every((i) => i.visibility === 'SUSPENDED'),
      ).toBe(true);
      await upload('jean', 'AUDIO', f('short.mp3')).expect(403);
      await api()
        .patch(`/api/v1/me/servant/teachings/${t1}`)
        .set(bearer(t('jean')))
        .send({ title: 'Nouveau titre' })
        .expect(403);
      // Aucune trace côté console des églises
      expect(await adminCounts()).toEqual(adminBefore);
    });

    it('réactivation : tout redevient visible', async () => {
      await setStatus('jean', { status: 'VERIFIED' }).expect(200);
      expect(await channelStatus('jean')).toBe('VERIFIED');
      await publicTeaching(t1).expect(200);
      await api().get(`/api/v1/servants/${slugs.jean}`).expect(200);
      await api().get(`/s/${sharedCode}`).expect(200);
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('jean')))
        .expect(200);
      expect(ch.body.canPublish).toBe(true);
    });

    it('changement de nom : profil en attente, contenus masqués jusqu’à la validation ; le nom suit', async () => {
      const m = await uploadReady('luc', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('luc', {
        mediaId: m,
        title: `Luc ${tag}`,
      }).expect(201);
      const id = res.body.id as string;
      await publicTeaching(id).expect(200);
      const upd = await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('luc')))
        .send({ displayName: `Prophète Luc Nouveau ${tag}` })
        .expect(200);
      expect(upd.body.status).toBe('PENDING');
      expect(await channelStatus('luc')).toBe('SUSPENDED');
      await publicTeaching(id).expect(404);
      const ch = await api()
        .get('/api/v1/me/servant/channel')
        .set(bearer(t('luc')))
        .expect(200);
      expect(ch.body).toMatchObject({ canPublish: false, reason: 'PENDING' });
      await setStatus('luc', { status: 'VERIFIED' }).expect(200);
      const pub = await publicTeaching(id).expect(200);
      expect(pub.body.servant.displayName).toBe(`Prophète Luc Nouveau ${tag}`);
      const org = await prisma.organization.findUniqueOrThrow({
        where: { id: (await channelOf('luc'))! },
      });
      expect(org).toMatchObject({
        name: `Prophète Luc Nouveau ${tag}`,
        verificationStatus: 'VERIFIED',
      });
    });

    it('un serviteur nommé prédicateur d’une église est suspendu : sa chaîne est masquée', async () => {
      const m = await uploadReady('marie', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('marie', {
        mediaId: m,
        title: `Marie ${tag}`,
      }).expect(201);
      const id = res.body.id as string;
      await publicTeaching(id).expect(200);
      const org = await api()
        .post('/api/v1/organizations')
        .set(bearer(t('leader')))
        .send({ country: 'CI', name: `Église ${tag}`, city: 'Abidjan' })
        .expect(201);
      orgIds.push(org.body.id as string);
      await api()
        .post(`/api/v1/branches/${org.body.mainBranchId}/members`)
        .set(bearer(t('leader')))
        .send({
          country: 'CI',
          phone: users.marie.local,
          role: 'PREACHER',
          firstName: 'Marie',
          lastName: `Yao${tag}`,
        })
        .expect(201);
      const me = await api()
        .get('/api/v1/me/servant')
        .set(bearer(t('marie')))
        .expect(200);
      expect(me.body).toMatchObject({
        status: 'SUSPENDED',
        suspensionReason: 'CHURCH_ROLE',
      });
      expect(await channelStatus('marie')).toBe('SUSPENDED');
      await publicTeaching(id).expect(404);
    });

    it('modération : un enseignement masqué par le Super Admin apparaît avec son motif dans Mon espace', async () => {
      await api()
        .patch(`/api/v1/admin/teachings/${t2}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'hide', reason: 'Propos contraires à la charte' })
        .expect(200);
      await publicTeaching(t2).expect(404);
      const mine = await api()
        .get(`/api/v1/me/servant/teachings/${t2}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(mine.body).toMatchObject({
        hiddenByAdmin: true,
        adminHiddenReason: 'Propos contraires à la charte',
        visibility: 'HIDDEN_BY_ADMIN',
      });
      await api()
        .patch(`/api/v1/admin/teachings/${t2}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'unhide' })
        .expect(200);
      await publicTeaching(t2).expect(200);
    });
  });

  describe('Signalement d’un enseignement', () => {
    it('un fidèle signale (une fois), pas le propriétaire, pas un contenu invisible', async () => {
      await api()
        .post(`/api/v1/catalog/teachings/${t1}/report`)
        .send({ reason: 'Propos choquants' })
        .expect(401);
      await api()
        .post(`/api/v1/catalog/teachings/${t1}/report`)
        .set(bearer(t('fidele')))
        .send({ reason: 'x' })
        .expect(400);
      const ok = await api()
        .post(`/api/v1/catalog/teachings/${t1}/report`)
        .set(bearer(t('fidele')))
        .send({ reason: 'Propos choquants' })
        .expect(201);
      expect(ok.body).toEqual({ reported: true });
      await api()
        .post(`/api/v1/catalog/teachings/${t1}/report`)
        .set(bearer(t('fidele')))
        .send({ reason: 'Propos choquants' })
        .expect(409);
      await api()
        .post(`/api/v1/catalog/teachings/${t1}/report`)
        .set(bearer(t('jean')))
        .send({ reason: 'Moi-même' })
        .expect(400);
      await api()
        .post(
          `/api/v1/catalog/teachings/00000000-0000-4000-8000-000000000000/report`,
        )
        .set(bearer(t('autre')))
        .send({ reason: 'Inconnu' })
        .expect(404);
    });

    it('la console filtre « Signalés » et par serviteur, et montre les motifs', async () => {
      const reported = await api()
        .get('/api/v1/admin/teachings?reported=true')
        .set(bearer(superAdmin))
        .expect(200);
      const ids = (reported.body.items as { id: string }[]).map((i) => i.id);
      expect(ids).toContain(t1);
      const row = (
        reported.body.items as {
          id: string;
          servant: unknown;
          counts: { reports: number };
        }[]
      ).find((i) => i.id === t1)!;
      expect(row.counts.reports).toBe(1);
      expect(row.servant).toMatchObject({ slug: slugs.jean, verified: true });
      const byServant = await api()
        .get(`/api/v1/admin/teachings?servantId=${profiles.jean}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(byServant.body.total).toBeGreaterThanOrEqual(4);
      expect(
        (byServant.body.items as { id: string }[]).some((i) => i.id === t1),
      ).toBe(true);
      const clean = await api()
        .get(
          `/api/v1/admin/teachings?reported=false&servantId=${profiles.jean}`,
        )
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        (clean.body.items as { id: string }[]).some((i) => i.id === t1),
      ).toBe(false);
      const detail = await api()
        .get(`/api/v1/admin/teachings/${t1}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.reports).toEqual([
        expect.objectContaining({ reason: 'Propos choquants' }),
      ]);
      const pending = await api()
        .get('/api/v1/admin/stats/pending')
        .set(bearer(superAdmin))
        .expect(200);
      expect(pending.body.reportedTeachings).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Suppression de compte', () => {
    it('le serviteur peut supprimer son compte : profil, identité, abonnements et chaîne sont traités', async () => {
      const m = await uploadReady('paul', 'AUDIO', f('short.mp3'));
      const res = await createTeaching('paul', {
        mediaId: m,
        title: `Paul ${tag}`,
      }).expect(201);
      const paulTeaching = res.body.id as string;
      const paulOrg = (await channelOf('paul'))!;
      // Paul suit Jean ; Eve suit Paul ; Paul signale un enseignement de Jean
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('paul')))
        .expect(200);
      await api()
        .post(`/api/v1/servants/${profiles.paul}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
      await api()
        .post(`/api/v1/catalog/teachings/${t2}/report`)
        .set(bearer(t('paul')))
        .send({ reason: 'Signalement de Paul' })
        .expect(201);
      const profile = await prisma.servantProfile.findUniqueOrThrow({
        where: { id: profiles.paul },
        include: { kyc: true },
      });
      expect(profile.kyc?.selfieMediaId).toBeTruthy();
      const selfieId = profile.kyc!.selfieMediaId!;

      await api()
        .post('/api/v1/auth/me/deletion/request')
        .set(bearer(t('paul')))
        .expect(200);
      await api()
        .delete('/api/v1/auth/me')
        .set(bearer(t('paul')))
        .send({ code: '2604', immediate: true, reason: 'PRIVACY' })
        .expect(200);

      expect(
        await prisma.servantProfile.count({ where: { userId: users.paul.id } }),
      ).toBe(0);
      expect(
        await prisma.servantKyc.count({ where: { servantId: profiles.paul } }),
      ).toBe(0);
      expect(await prisma.mediaFile.count({ where: { id: selfieId } })).toBe(0);
      expect(
        await prisma.servantFollow.count({ where: { userId: users.paul.id } }),
      ).toBe(0);
      expect(
        await prisma.servantFollow.count({
          where: { servantId: profiles.paul },
        }),
      ).toBe(0);
      expect(
        await prisma.teachingReport.count({
          where: { reporterId: users.paul.id },
        }),
      ).toBe(0);
      const org = await prisma.organization.findUniqueOrThrow({
        where: { id: paulOrg },
      });
      expect(org).toMatchObject({
        verificationStatus: 'SUSPENDED',
        name: 'Compte supprimé',
      });
      const teaching = await prisma.teaching.findUniqueOrThrow({
        where: { id: paulTeaching },
      });
      expect(teaching).toMatchObject({ status: 'ARCHIVED', mediaId: null });
      expect(
        await prisma.mediaFile.count({ where: { organizationId: paulOrg } }),
      ).toBe(0);
      await publicTeaching(paulTeaching).expect(404);
      await api().get(`/api/v1/servants/${slugs.paul}`).expect(404);
    });

    it('un serviteur sans chaîne (jamais publié) peut aussi supprimer son compte', async () => {
      await makeUser('vide', 'Zoé', `Vide${tag}`);
      const res = await api()
        .post('/api/v1/me/servant')
        .set(bearer(t('vide')))
        .send({
          typeId: prophete.id,
          displayName: `Prophète Zoé ${tag}`,
          bio: 'Ministère de délivrance et d’évangélisation.',
          city: 'Abidjan',
          noChurch: true,
        })
        .expect(201);
      expect(res.body.id).toBeTruthy();
      await api()
        .post('/api/v1/auth/me/deletion/request')
        .set(bearer(t('vide')))
        .expect(200);
      await api()
        .delete('/api/v1/auth/me')
        .set(bearer(t('vide')))
        .send({ code: '2604', immediate: true, reason: 'PRIVACY' })
        .expect(200);
      expect(
        await prisma.servantProfile.count({ where: { userId: users.vide.id } }),
      ).toBe(0);
    });
  });
});

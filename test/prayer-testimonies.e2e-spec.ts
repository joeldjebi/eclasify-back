import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { TokenService } from '../src/auth/token.service';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrayerRetentionService } from '../src/prayer/prayer-retention.service';
import { PrayerTestimonyService } from '../src/prayer/testimony/prayer-testimony.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PushNotifyService } from '../src/push/push-notify.service';
import { loginSuperAdmin, randomCiPhone } from './helpers';

/**
 * Témoignages d'exaucement : création, visibilité des intercesseurs, modération, page publique,
 * signalements, suppression et purge. Tout ce que ce fichier crée est supprimé à la fin.
 */
describe('Témoignages d’exaucement (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Tem${Date.now()}`;
  const PLAIN = `Secret-${tag}-guerison-de-ma-mere`;
  const TEXT = `Dieu a gueri ma mere ${tag}, merci a tous.`;

  let superAdmin: string;
  let countryId: string;
  let originalLimits: {
    intercessorsPerRequestMax: number;
    testimonyAutoPublish: boolean;
  };
  const users: Record<string, { id: string; token: string }> = {};
  const createdUserIds: string[] = [];
  const profileIds: Record<string, string> = {};
  const t = (k: string) => users[k].token;
  let pushSpy: jest.SpyInstance;

  const makeUser = async (key: string, firstName: string) => {
    const u = await prisma.user.create({
      data: {
        phone: `+225${randomCiPhone()}`,
        firstName,
        lastName: 'Nomcomplet',
        countryId,
      },
    });
    createdUserIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken };
  };

  const becomeIntercessor = async (
    key: string,
    name: string,
    verify = true,
  ) => {
    const res = await api()
      .post('/api/v1/me/intercessor')
      .set(bearer(t(key)))
      .send({ displayName: name, bio: `Bio de ${name}` })
      .expect(201);
    profileIds[key] = res.body.id as string;
    if (verify)
      await api()
        .patch(`/api/v1/admin/intercessors/${profileIds[key]}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
  };

  const sendRequest = async (key: string) => {
    const res = await api()
      .post('/api/v1/me/prayer-requests')
      .set(bearer(t(key)))
      .send({ text: PLAIN, toIntercessors: true, intercessorConsent: true })
      .expect(201);
    return res.body.id as string;
  };

  const commit = (key: string, requestId: string) =>
    api()
      .post(`/api/v1/intercession/requests/${requestId}/commit`)
      .set(bearer(t(key)))
      .send({ mode: 'DAILY', days: 3, times: ['18:00'] })
      .expect(201);

  const testimonyBody = (over: Record<string, unknown> = {}) => ({
    text: TEXT,
    anonymous: false,
    thanksNote: 'Merci pour vos prieres',
    publicConsent: true,
    ...over,
  });

  const myCommitments = (key: string) =>
    api()
      .get('/api/v1/intercession/commitments')
      .set(bearer(t(key)))
      .expect(200);

  const publicPage = (key: string) =>
    api().get(`/api/v1/intercessors/${profileIds[key]}`).expect(200);

  let reqMain: string;
  let testimonyMain: string;
  let req2: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    pushSpy = jest.spyOn(app.get(PushNotifyService), 'notifyUsers');
    superAdmin = await loginSuperAdmin(app);
    const country = await prisma.country.findUniqueOrThrow({
      where: { iso2: 'CI' },
    });
    countryId = country.id;
    originalLimits = {
      intercessorsPerRequestMax: country.intercessorsPerRequestMax,
      testimonyAutoPublish: country.testimonyAutoPublish,
    };
    // Validation manuelle du Super Admin pour les parcours de modération ci-dessous ;
    // la publication automatique a son propre groupe en fin de fichier
    await prisma.country.update({
      where: { id: countryId },
      data: { intercessorsPerRequestMax: 10, testimonyAutoPublish: false },
    });
    for (const [k, n] of [
      ['o1', 'Marie'],
      ['o2', 'Nadia'],
      ['o3', 'Olive'],
      ['o4', 'Pauline'],
      ['o5', 'Sarah'],
      ['o6', 'Tina'],
      ['o7', 'Ursule'],
      ['v1', 'Vanessa'],
      ['v2', 'Victor'],
      ['ia', 'Abel'],
      ['ib', 'Boaz'],
      ['ic', 'Cyrus'],
      ['r1', 'Rita'],
      ['r2', 'Rose'],
      ['r3', 'Rachel'],
      ['c1', 'Clarisse'],
      ['c2', 'Celine'],
      ['f1', 'Fanny'],
    ])
      await makeUser(k, n);
    await becomeIntercessor('ia', `Abel ${tag}`);
    await becomeIntercessor('ib', `Boaz ${tag}`);
    await becomeIntercessor('ic', `Cyrus ${tag}`, false);
  });

  afterAll(async () => {
    try {
      await prisma.country.update({
        where: { id: countryId },
        data: originalLimits,
      });
      await prisma.prayerRequest.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.intercessorProfile.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      await prisma.prayerRequestPenalty.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.mediaFile.deleteMany({
        where: { uploadedById: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    } catch (error) {
      console.warn(`Nettoyage incomplet : ${String(error)}`);
    }
    pushSpy.mockRestore();
    await app.close();
  });

  describe('Création', () => {
    it('refuse un témoignage tant que la demande n’est pas exaucée', async () => {
      reqMain = await sendRequest('o1');
      await commit('ia', reqMain);
      await commit('ib', reqMain);
      await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/testimony`)
        .set(bearer(t('o1')))
        .send(testimonyBody())
        .expect(409);
    });

    it('valide le texte (10-1000) et le mot de remerciement (280)', async () => {
      await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/answered`)
        .set(bearer(t('o1')))
        .send({ testimony: testimonyBody({ text: 'court' }) })
        .expect(400);
      await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/answered`)
        .set(bearer(t('o1')))
        .send({ testimony: testimonyBody({ thanksNote: 'x'.repeat(281) }) })
        .expect(400);
      const still = await api()
        .get(`/api/v1/me/prayer-requests/${reqMain}`)
        .set(bearer(t('o1')))
        .expect(200);
      expect(still.body.status).not.toBe('ANSWERED');
    });

    it('un intercesseur se retire volontairement : il ne verra pas le témoignage', async () => {
      const list = await myCommitments('ib');
      const c = list.body.items.find(
        (i: { request: { id: string } | null }) => i.request?.id === reqMain,
      );
      await api()
        .delete(`/api/v1/intercession/commitments/${c.id}`)
        .set(bearer(t('ib')))
        .expect(200);
    });

    it('exauce avec un témoignage : PENDING, push aux intercesseurs engagés', async () => {
      pushSpy.mockClear();
      const res = await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/answered`)
        .set(bearer(t('o1')))
        .send({ testimony: testimonyBody() })
        .expect(200);
      expect(res.body.status).toBe('ANSWERED');
      expect(res.body.testimony).toMatchObject({
        text: TEXT,
        anonymous: false,
        thanksNote: 'Merci pour vos prieres',
        publicConsent: true,
        status: 'PENDING',
        rejectionReason: null,
        hidden: false,
      });
      testimonyMain = res.body.testimony.id as string;

      const commitmentA = (await myCommitments('ia')).body.items[0] as {
        id: string;
      };
      const calls = pushSpy.mock.calls.filter((c) =>
        (c[1] as { body: string }).body.includes('a témoigné'),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toEqual([users['ia'].id]);
      expect(calls[0][1]).toMatchObject({
        route: `eclesify://app/intercession/commitments/${commitmentA.id}`,
        body: 'Marie a témoigné : sa prière a été exaucée.',
        bodyEn: 'Marie shared a testimony: their prayer was answered.',
      });
      expect(JSON.stringify(calls[0][1])).not.toContain(TEXT);
    });

    it('un second témoignage est refusé (409), via l’exaucement comme via la route dédiée', async () => {
      await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/testimony`)
        .set(bearer(t('o1')))
        .send(testimonyBody())
        .expect(409);
      await api()
        .post(`/api/v1/me/prayer-requests/${reqMain}/answered`)
        .set(bearer(t('o1')))
        .send({ testimony: testimonyBody() })
        .expect(409);
    });

    it('le fidèle voit son témoignage dans le détail de sa demande', async () => {
      const res = await api()
        .get(`/api/v1/me/prayer-requests/${reqMain}`)
        .set(bearer(t('o1')))
        .expect(200);
      expect(res.body.testimony).toMatchObject({
        id: testimonyMain,
        status: 'PENDING',
        publicConsent: true,
      });
    });
  });

  describe('Visibilité des intercesseurs', () => {
    it('l’intercesseur engagé voit toujours le témoignage et le mot de remerciement', async () => {
      const item = (await myCommitments('ia')).body.items.find(
        (i: { request: { id: string } | null }) => i.request?.id === reqMain,
      );
      expect(item.request.testimony).toMatchObject({
        text: TEXT,
        anonymous: false,
        displayName: 'Marie',
        thanksNote: 'Merci pour vos prieres',
      });
      expect(item.request.testimony.createdAt).toBeDefined();
    });

    it('l’intercesseur retiré volontairement ne le voit pas', async () => {
      const items = (await myCommitments('ib')).body.items as {
        request: { testimony: unknown } | null;
      }[];
      for (const i of items) expect(i.request?.testimony ?? null).toBeNull();
    });
  });

  describe('Page publique', () => {
    it('n’affiche rien tant que le témoignage n’est pas approuvé', async () => {
      const res = await publicPage('ia');
      expect(res.body.testimonies.items).toEqual([]);
    });

    it('le Super Admin voit le texte du témoignage, jamais celui de la demande', async () => {
      const res = await api()
        .get('/api/v1/admin/prayer-testimonies?status=PENDING&limit=100')
        .set(bearer(superAdmin))
        .expect(200);
      const item = res.body.items.find(
        (i: { id: string }) => i.id === testimonyMain,
      );
      expect(item).toMatchObject({
        text: TEXT,
        displayName: 'Marie',
        status: 'PENDING',
        intercessorsCount: 1,
      });
      expect(JSON.stringify(res.body)).not.toContain(PLAIN);
      expect(res.body.total).toBeGreaterThanOrEqual(1);
    });

    it('modération : motif obligatoire au refus, refus puis correction, approbation', async () => {
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/moderation`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED' })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/moderation`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED', reason: 'Trop vague' })
        .expect(200);
      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${reqMain}`)
        .set(bearer(t('o1')))
        .expect(200);
      expect(mine.body.testimony).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Trop vague',
      });
      // Le fidèle corrige : retour en attente
      const edited = await api()
        .patch(`/api/v1/me/prayer-requests/${reqMain}/testimony`)
        .set(bearer(t('o1')))
        .send({ text: `${TEXT} Plus de details.` })
        .expect(200);
      expect(edited.body).toMatchObject({
        status: 'PENDING',
        rejectionReason: null,
      });
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/moderation`)
        .set(bearer(superAdmin))
        .send({ status: 'APPROVED' })
        .expect(200);
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/moderation`)
        .set(bearer(superAdmin))
        .send({ status: 'APPROVED' })
        .expect(409);
      const audits = await prisma.auditLog.findMany({
        where: {
          entityId: testimonyMain,
          action: { startsWith: 'prayer_testimony.' },
        },
      });
      expect(audits.map((a) => a.action)).toEqual(
        expect.arrayContaining([
          'prayer_testimony.create',
          'prayer_testimony.reject',
          'prayer_testimony.update',
          'prayer_testimony.approve',
        ]),
      );
    });

    it('approuvé : visible sur la page, sans donnée de demande ; non modifiable', async () => {
      const res = await publicPage('ia');
      expect(res.body).toMatchObject({
        id: profileIds['ia'],
        displayName: `Abel ${tag}`,
        organization: null,
        country: { iso2: 'CI' },
        stats: { requestsCarried: 1, answered: 1 },
      });
      expect(res.body.since).toBeDefined();
      expect(res.body.testimonies.items).toHaveLength(1);
      expect(res.body.testimonies.items[0]).toEqual({
        id: testimonyMain,
        text: `${TEXT} Plus de details.`,
        format: 'TEXT',
        media: null,
        displayName: 'Marie',
        city: null,
        createdAt: expect.any(String),
      });
      expect(res.body.testimonies.nextCursor).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain(PLAIN);
      const list = await api()
        .get(`/api/v1/intercessors/${profileIds['ia']}/testimonies?limit=1`)
        .expect(200);
      expect(list.body.items).toHaveLength(1);
      // Bloc « Prière » de l'accueil : témoignage public, tous intercesseurs confondus
      const home = await api()
        .get('/api/v1/intercessors/highlights')
        .expect(200);
      expect(home.body.intercessors.total).toBeGreaterThanOrEqual(2);
      expect(home.body.intercessors.items.length).toBeLessThanOrEqual(4);
      expect(
        home.body.intercessors.items.map((i: { id: string }) => i.id),
      ).not.toContain(profileIds['ic']);
      expect(
        home.body.testimonies.find(
          (i: { id: string }) => i.id === testimonyMain,
        ),
      ).toEqual({
        id: testimonyMain,
        text: `${TEXT} Plus de details.`,
        format: 'TEXT',
        media: null,
        displayName: 'Marie',
        city: null,
        createdAt: expect.any(String),
        intercessorsCount: 1,
      });
      expect(JSON.stringify(home.body)).not.toContain(PLAIN);
      // L'intercesseur retiré n'est pas rattaché
      expect((await publicPage('ib')).body.testimonies.items).toEqual([]);
      await api()
        .patch(`/api/v1/me/prayer-requests/${reqMain}/testimony`)
        .set(bearer(t('o1')))
        .send({ text: `${TEXT} Autre.` })
        .expect(409);
    });

    it('anonyme : « Un fidèle » (A believer en anglais)', async () => {
      await prisma.prayerTestimony.update({
        where: { id: testimonyMain },
        data: { anonymous: true },
      });
      const fr = await publicPage('ia');
      expect(fr.body.testimonies.items[0].displayName).toBe('Un fidèle');
      const en = await api()
        .get(`/api/v1/intercessors/${profileIds['ia']}?lang=en`)
        .expect(200);
      expect(en.body.testimonies.items[0].displayName).toBe('A believer');
      await prisma.prayerTestimony.update({
        where: { id: testimonyMain },
        data: { anonymous: false },
      });
    });

    it('profil non validé : 404 sur la page et absent de l’annuaire', async () => {
      await api().get(`/api/v1/intercessors/${profileIds['ic']}`).expect(404);
      await api()
        .get(`/api/v1/intercessors/${profileIds['ic']}/testimonies`)
        .expect(404);
      const dir = await api()
        .get(`/api/v1/intercessors?q=${tag}&limit=50`)
        .expect(200);
      const ids = dir.body.items.map((i: { id: string }) => i.id);
      expect(ids).toEqual(
        expect.arrayContaining([profileIds['ia'], profileIds['ib']]),
      );
      expect(ids).not.toContain(profileIds['ic']);
      // Tri par exaucés : Abel (1 exaucé) avant Boaz (retiré, 0)
      expect(ids.indexOf(profileIds['ia'])).toBeLessThan(
        ids.indexOf(profileIds['ib']),
      );
      expect(dir.body.items[0].stats).toEqual(
        expect.objectContaining({ requestsCarried: expect.any(Number) }),
      );
      expect(dir.body).toMatchObject({ page: 1, limit: 50 });
    });
  });

  describe('Signalement et masquage', () => {
    it('un signalement par fidèle ; masquage automatique au troisième', async () => {
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('o1')))
        .send({})
        .expect(400);
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('r1')))
        .send({ reason: 'Inapproprié' })
        .expect(200);
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('r1')))
        .send({})
        .expect(200);
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('r2')))
        .send({})
        .expect(200);
      expect((await publicPage('ia')).body.testimonies.items).toHaveLength(1);
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('r3')))
        .send({})
        .expect(200);
      expect((await publicPage('ia')).body.testimonies.items).toEqual([]);
      const row = await prisma.prayerTestimony.findUniqueOrThrow({
        where: { id: testimonyMain },
      });
      expect(row.isHidden).toBe(true);
      // Masqué : plus signalable publiquement
      await api()
        .post(`/api/v1/prayer-testimonies/${testimonyMain}/report`)
        .set(bearer(t('r3')))
        .send({})
        .expect(404);
      // Les intercesseurs engagés le voient toujours
      const item = (await myCommitments('ia')).body.items.find(
        (i: { request: { id: string } | null }) => i.request?.id === reqMain,
      );
      expect(item.request.testimony.text).toContain(TEXT);
    });

    it('le Super Admin rétablit, puis masque avec motif', async () => {
      const hiddenList = await api()
        .get('/api/v1/admin/prayer-testimonies?hidden=true&limit=100')
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        hiddenList.body.items.find(
          (i: { id: string }) => i.id === testimonyMain,
        ),
      ).toMatchObject({ hidden: true, pendingReports: 3 });
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: true })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: false })
        .expect(200);
      expect((await publicPage('ia')).body.testimonies.items).toHaveLength(1);
      const hid = await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: true, reason: 'Contenu douteux' })
        .expect(200);
      expect(hid.body).toMatchObject({
        hidden: true,
        hiddenByAdmin: true,
        hiddenReason: 'Contenu douteux',
        pendingReports: 0,
      });
      expect((await publicPage('ia')).body.testimonies.items).toEqual([]);
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${testimonyMain}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: false })
        .expect(200);
    });
  });

  describe('Sans consentement public', () => {
    it('privé : visible des intercesseurs seulement, jamais modéré ni public', async () => {
      req2 = await sendRequest('o2');
      await commit('ia', req2);
      await api()
        .post(`/api/v1/me/prayer-requests/${req2}/answered`)
        .set(bearer(t('o2')))
        .send({
          testimony: testimonyBody({
            text: `Prive ${tag} merci Seigneur`,
            publicConsent: false,
            anonymous: true,
          }),
        })
        .expect(200);
      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${req2}`)
        .set(bearer(t('o2')))
        .expect(200);
      expect(mine.body.testimony).toMatchObject({
        publicConsent: false,
        status: null,
        rejectionReason: null,
        hidden: false,
      });
      const page = await publicPage('ia');
      expect(JSON.stringify(page.body)).not.toContain(`Prive ${tag}`);
      const admin = await api()
        .get('/api/v1/admin/prayer-testimonies?limit=100')
        .set(bearer(superAdmin))
        .expect(200);
      expect(JSON.stringify(admin.body)).not.toContain(`Prive ${tag}`);
      await api()
        .patch(
          `/api/v1/admin/prayer-testimonies/${mine.body.testimony.id}/moderation`,
        )
        .set(bearer(superAdmin))
        .send({ status: 'APPROVED' })
        .expect(404);
      const item = (await myCommitments('ia')).body.items.find(
        (i: { request: { id: string } | null }) => i.request?.id === req2,
      );
      expect(item.request.testimony).toMatchObject({
        anonymous: true,
        displayName: 'Un fidèle',
      });
    });

    it('le fidèle peut accorder le consentement ensuite (PENDING), puis supprimer', async () => {
      const res = await api()
        .patch(`/api/v1/me/prayer-requests/${req2}/testimony`)
        .set(bearer(t('o2')))
        .send({ publicConsent: true })
        .expect(200);
      expect(res.body).toMatchObject({
        publicConsent: true,
        status: 'PENDING',
      });
      await api()
        .delete(`/api/v1/me/prayer-requests/${req2}/testimony`)
        .set(bearer(t('o2')))
        .expect(200);
      await api()
        .delete(`/api/v1/me/prayer-requests/${req2}/testimony`)
        .set(bearer(t('o2')))
        .expect(404);
      // Témoignage écrit plus tard, par la route dédiée
      await api()
        .post(`/api/v1/me/prayer-requests/${req2}/testimony`)
        .set(bearer(t('o2')))
        .send(testimonyBody({ publicConsent: false }))
        .expect(201);
    });
  });

  describe('Suppression et purge', () => {
    it('le fidèle qui supprime sa demande supprime son témoignage', async () => {
      const req3 = await sendRequest('o3');
      await api()
        .post(`/api/v1/me/prayer-requests/${req3}/answered`)
        .set(bearer(t('o3')))
        .send({ testimony: testimonyBody() })
        .expect(200);
      expect(
        await prisma.prayerTestimony.count({ where: { requestId: req3 } }),
      ).toBe(1);
      await api()
        .delete(`/api/v1/me/prayer-requests/${req3}`)
        .set(bearer(t('o3')))
        .expect(200);
      expect(
        await prisma.prayerTestimony.count({
          where: { userId: users['o3'].id },
        }),
      ).toBe(0);
    });

    it('la purge conserve le témoignage approuvé et retire les autres orphelins', async () => {
      const req4 = await sendRequest('o4');
      await commit('ia', req4);
      const res = await api()
        .post(`/api/v1/me/prayer-requests/${req4}/answered`)
        .set(bearer(t('o4')))
        .send({
          testimony: testimonyBody({ text: `Purge ${tag} approuve ici` }),
        })
        .expect(200);
      const id = res.body.testimony.id as string;
      await api()
        .patch(`/api/v1/admin/prayer-testimonies/${id}/moderation`)
        .set(bearer(superAdmin))
        .send({ status: 'APPROVED' })
        .expect(200);
      // Le témoignage privé de o2 (demande purgée aussi) disparaît à la purge
      const old = new Date(Date.now() - 400 * 24 * 60 * 60_000);
      await prisma.prayerRequest.updateMany({
        where: { id: { in: [req4, req2] } },
        data: { lastActivityAt: old },
      });
      await app.get(PrayerRetentionService).cleanup();
      expect(await prisma.prayerRequest.count({ where: { id: req4 } })).toBe(0);
      const kept = await prisma.prayerTestimony.findUniqueOrThrow({
        where: { id },
      });
      expect(kept.requestId).toBeNull();
      const page = await publicPage('ia');
      expect(
        page.body.testimonies.items.map((i: { id: string }) => i.id),
      ).toContain(id);
      expect(page.body.stats.requestsCarried).toBeGreaterThanOrEqual(2);
      expect(
        await prisma.prayerTestimony.count({
          where: { userId: users['o2'].id },
        }),
      ).toBe(0);
    });
  });

  describe('Statistiques', () => {
    it('/admin/prayer/stats compte les témoignages par statut', async () => {
      const res = await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(superAdmin))
        .expect(200);
      expect(res.body.prayerTestimonies).toMatchObject({
        byStatus: {
          PENDING: expect.any(Number),
          APPROVED: expect.any(Number),
          REJECTED: expect.any(Number),
        },
        total: expect.any(Number),
        privateOnly: expect.any(Number),
        hidden: expect.any(Number),
        reports: expect.any(Number),
      });
      expect(
        res.body.prayerTestimonies.byStatus.APPROVED,
      ).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Publication automatique (réglage du pays par le Super Admin)', () => {
    const CLEAN = 'Dieu a gueri ma mere, merci a tous les intercesseurs.';
    const setAuto = (value: boolean) =>
      prisma.country.update({
        where: { id: countryId },
        data: { testimonyAutoPublish: value },
      });
    const answer = async (key: string, text: string) => {
      const req = await sendRequest(key);
      await commit('ia', req);
      const res = await api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t(key)))
        .send({ testimony: testimonyBody({ text }) })
        .expect(200);
      return res.body.testimony as { id: string; status: string };
    };
    afterAll(() => setAuto(false));

    it('activée : un témoignage sans lien, numéro ni mot blessant est publié tout de suite', async () => {
      await setAuto(true);
      const tm = await answer('o5', CLEAN);
      expect(tm.status).toBe('APPROVED');
      const home = await api()
        .get('/api/v1/intercessors/highlights')
        .expect(200);
      expect(home.body.testimonies.map((i: { id: string }) => i.id)).toContain(
        tm.id,
      );
      const log = await prisma.auditLog.findFirst({
        where: { action: 'prayer_testimony.create', entityId: tm.id },
      });
      expect(log?.data).toMatchObject({ autoPublished: true });
    });

    it('activée, mais un numéro de téléphone : en attente du Super Admin', async () => {
      await setAuto(true);
      const tm = await answer(
        'o6',
        'Dieu a repondu ! Appelez-moi au 07 07 12 34 56 pour en parler.',
      );
      expect(tm.status).toBe('PENDING');
      const home = await api()
        .get('/api/v1/intercessors/highlights')
        .expect(200);
      expect(
        home.body.testimonies.map((i: { id: string }) => i.id),
      ).not.toContain(tm.id);
    });

    it('désactivée par le Super Admin : en attente, même sans filtre déclenché', async () => {
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ testimonyAutoPublish: false })
        .expect(200);
      const tm = await answer('o7', CLEAN);
      expect(tm.status).toBe('PENDING');
    });
  });
  describe('Ville et « Voir tout » des prières exaucées', () => {
    const CLEAN = 'Dieu a gueri ma mere, merci a tous les intercesseurs.';
    const setAuto = (value: boolean) =>
      prisma.country.update({
        where: { id: countryId },
        data: { testimonyAutoPublish: value },
      });
    const answer = async (key: string, over: Record<string, unknown>) => {
      const req = await sendRequest(key);
      await commit('ia', req);
      return api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t(key)))
        .send({ testimony: testimonyBody({ text: CLEAN, ...over }) });
    };
    beforeAll(() => setAuto(true));
    afterAll(() => setAuto(false));

    it('témoignage en échec : la demande n’est pas marquée exaucée, le fidèle peut réessayer', async () => {
      const req = await sendRequest('f1');
      await commit('ia', req);
      const spy = jest
        .spyOn(app.get(PrayerTestimonyService), 'create')
        .mockRejectedValueOnce(new Error('panne simulée'));
      const send = () =>
        api()
          .post(`/api/v1/me/prayer-requests/${req}/answered`)
          .set(bearer(t('f1')))
          .send({ testimony: testimonyBody({ text: CLEAN }) });
      try {
        await send().expect(500);
      } finally {
        spy.mockRestore();
      }
      const after = await prisma.prayerRequest.findUniqueOrThrow({
        where: { id: req },
        select: { status: true, answeredAt: true, testimony: true },
      });
      expect(after).toMatchObject({ answeredAt: null, testimony: null });
      expect(after.status).not.toBe('ANSWERED');
      // L'engagement de l'intercesseur n'a pas été clos
      expect(
        await prisma.intercessorCommitment.count({
          where: { requestId: req, status: 'ACTIVE' },
        }),
      ).toBe(1);

      const ok = await send().expect(200);
      expect(ok.body.status).toBe('ANSWERED');
      expect(ok.body.testimony).toMatchObject({ status: 'APPROVED' });
    });

    it('ville facultative : enregistrée, puis montrée à l’accueil, dans « Voir tout », aux intercesseurs et au Super Admin', async () => {
      const res = await answer('c1', { city: '  Abidjan  ', anonymous: true });
      expect(res.status).toBe(200);
      const tm = res.body.testimony as { id: string };
      expect(res.body.testimony).toMatchObject({
        city: 'Abidjan',
        status: 'APPROVED',
      });

      const home = await api()
        .get('/api/v1/intercessors/highlights')
        .expect(200);
      expect(
        home.body.testimonies.find((i: { id: string }) => i.id === tm.id),
      ).toMatchObject({
        city: 'Abidjan',
        displayName: 'Un fidèle',
        intercessorsCount: 1,
      });

      // « Voir tout » : public, paginé, même format que l'accueil
      const all = await api()
        .get('/api/v1/prayer-testimonies?limit=100')
        .expect(200);
      expect(all.body).toMatchObject({
        total: expect.any(Number),
        page: 1,
        limit: 100,
      });
      expect(
        all.body.items.find((i: { id: string }) => i.id === tm.id),
      ).toMatchObject({
        city: 'Abidjan',
        format: 'TEXT',
        intercessorsCount: 1,
      });
      const page2 = await api()
        .get('/api/v1/prayer-testimonies?limit=1&page=2')
        .expect(200);
      expect(page2.body.items.length).toBeLessThanOrEqual(1);

      const commitments = await myCommitments('ia');
      const c = commitments.body.items.find(
        (i: { request: { testimony: { city?: string } | null } | null }) =>
          i.request?.testimony?.city === 'Abidjan',
      );
      expect(c).toBeDefined();

      const admin = await api()
        .get('/api/v1/admin/prayer-testimonies?status=APPROVED&limit=100')
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        admin.body.items.find((i: { id: string }) => i.id === tm.id),
      ).toMatchObject({ city: 'Abidjan' });
    });

    it('ville trop longue : 400 ; un numéro dans la ville : en attente, corrigé puis publié', async () => {
      const long = await answer('c2', { city: 'x'.repeat(61) });
      expect(long.status).toBe(400);

      const res = await answer('c2', { city: 'Appelez le 07 07 12 34 56' });
      expect(res.status).toBe(200);
      expect(res.body.testimony.status).toBe('PENDING');
      const all = await api()
        .get('/api/v1/prayer-testimonies?limit=100')
        .expect(200);
      expect(all.body.items.map((i: { id: string }) => i.id)).not.toContain(
        res.body.testimony.id,
      );

      const req = (
        await prisma.prayerTestimony.findUniqueOrThrow({
          where: { id: res.body.testimony.id as string },
          select: { requestId: true },
        })
      ).requestId!;
      const fixed = await api()
        .patch(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('c2')))
        .send({ city: 'Bouaké' })
        .expect(200);
      expect(fixed.body).toMatchObject({ city: 'Bouaké', status: 'APPROVED' });
    });
  });

  describe('Note vocale et vidéo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eclesify-ptm-'));
    const voiceFile = join(dir, 'voix.m4a');
    let processor: MediaProcessorService;

    const upload = (key: string, format = 'VOICE') =>
      api()
        .post('/api/v1/testimonies/media')
        .set(bearer(t(key)))
        .field('format', format)
        .attach('file', readFileSync(voiceFile), {
          filename: 'voix.m4a',
          contentType: 'audio/mp4',
        })
        .expect(201)
        .then((r) => r.body.id as string);

    const answered = async (key: string) => {
      const req = await sendRequest(key);
      await commit('ia', req);
      return req;
    };

    const voiceBody = (mediaId: string, over: Record<string, unknown> = {}) =>
      testimonyBody({
        text: undefined,
        format: 'VOICE',
        mediaId,
        consentMedia: true,
        ...over,
      });

    beforeAll(() => {
      processor = app.get(MediaProcessorService);
      execFileSync('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=3',
        '-c:a',
        'aac',
        voiceFile,
      ]);
    });
    afterAll(async () => {
      await processor.whenIdle();
      rmSync(dir, { recursive: true, force: true });
      await prisma.country.update({
        where: { id: countryId },
        data: { testimonyAutoPublish: false },
      });
    });

    it('refuse sans fichier, sans consentement, en anonyme, ou un fichier joint à l’écrit', async () => {
      const req = await answered('v1');
      const mediaId = await upload('v1');
      const post = (body: object) =>
        api()
          .post(`/api/v1/me/prayer-requests/${req}/answered`)
          .set(bearer(t('v1')))
          .send({ testimony: body })
          .expect(400);
      await post(voiceBody(mediaId, { mediaId: undefined }));
      await post(voiceBody(mediaId, { consentMedia: false }));
      await post(voiceBody(mediaId, { anonymous: true }));
      await post(testimonyBody({ mediaId }));
      // Rien n'a changé : la demande n'est pas marquée exaucée
      const detail = await api()
        .get(`/api/v1/me/prayer-requests/${req}`)
        .set(bearer(t('v1')))
        .expect(200);
      expect(detail.body.status).not.toBe('ANSWERED');
      // Le fichier d'un autre fidèle est introuvable
      await api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t('v2')))
        .send({ testimony: voiceBody(mediaId) })
        .expect(404);
    });

    it('voix : publiée tout de suite (sans validation du Super Admin) ; le fidèle, l’intercesseur et le Super Admin l’écoutent', async () => {
      await prisma.country.update({
        where: { id: countryId },
        data: { testimonyAutoPublish: true },
      });
      const req = await answered('v2');
      const mediaId = await upload('v2');
      const res = await api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t('v2')))
        .send({ testimony: voiceBody(mediaId) })
        .expect(200);
      const tm = res.body.testimony as {
        id: string;
        status: string;
        format: string;
        text: string;
      };
      expect(tm).toMatchObject({
        status: 'APPROVED',
        format: 'VOICE',
        text: '',
      });
      await processor.whenIdle();

      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${req}`)
        .set(bearer(t('v2')))
        .expect(200);
      expect(mine.body.testimony.media).toMatchObject({
        id: mediaId,
        format: 'VOICE',
        status: 'READY',
      });
      expect(mine.body.testimony.media.url).toEqual(expect.any(String));

      const commitments = await myCommitments('ia');
      const c = commitments.body.items.find(
        (i: { request: { id: string } | null }) => i.request?.id === req,
      );
      expect(c.request.testimony).toMatchObject({ format: 'VOICE' });
      expect(c.request.testimony.media.url).toEqual(expect.any(String));

      // Visible à l'accueil sans aucune action du Super Admin
      const home = await api()
        .get('/api/v1/intercessors/highlights')
        .expect(200);
      const item = home.body.testimonies.find(
        (i: { id: string }) => i.id === tm.id,
      );
      expect(item).toMatchObject({ format: 'VOICE', displayName: 'Victor' });
      expect(item.media.url).toEqual(expect.any(String));

      // Le Super Admin le retrouve parmi les publiés et peut toujours l'écouter
      const admin = await api()
        .get('/api/v1/admin/prayer-testimonies?status=APPROVED&limit=100')
        .set(bearer(superAdmin))
        .expect(200);
      const row = admin.body.items.find((i: { id: string }) => i.id === tm.id);
      expect(row).toMatchObject({ format: 'VOICE' });
      expect(row.media.url).toEqual(expect.any(String));
    });

    it('voix avec publication automatique désactivée dans le pays : en attente du Super Admin', async () => {
      await prisma.country.update({
        where: { id: countryId },
        data: { testimonyAutoPublish: false },
      });
      try {
        const req = await answered('v2');
        const mediaId = await upload('v2');
        const res = await api()
          .post(`/api/v1/me/prayer-requests/${req}/answered`)
          .set(bearer(t('v2')))
          .send({ testimony: voiceBody(mediaId) })
          .expect(200);
        expect(res.body.testimony).toMatchObject({
          status: 'PENDING',
          format: 'VOICE',
        });
        await processor.whenIdle();
      } finally {
        await prisma.country.update({
          where: { id: countryId },
          data: { testimonyAutoPublish: true },
        });
      }
    });

    it('un fichier déjà joint ne peut pas l’être à un second témoignage', async () => {
      const used = await prisma.prayerTestimony.findFirstOrThrow({
        where: { userId: users.v2.id, mediaId: { not: null } },
        select: { mediaId: true },
      });
      const req = await answered('v2');
      await api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t('v2')))
        .send({ testimony: voiceBody(used.mediaId!) })
        .expect(400);
    });

    it('retour à l’écrit : texte exigé, le fichier est supprimé ; supprimer le témoignage supprime sa voix', async () => {
      const req = await answered('v1');
      const first = await upload('v1');
      await api()
        .post(`/api/v1/me/prayer-requests/${req}/answered`)
        .set(bearer(t('v1')))
        .send({ testimony: voiceBody(first, { publicConsent: false }) })
        .expect(200);
      // Nouvel enregistrement : l'ancien fichier part
      const second = await upload('v1');
      await api()
        .patch(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('v1')))
        .send({ format: 'VOICE', mediaId: second, consentMedia: true })
        .expect(200);
      expect(
        await prisma.mediaFile.findUnique({ where: { id: first } }),
      ).toBeNull();
      await api()
        .patch(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('v1')))
        .send({ format: 'TEXT' })
        .expect(400);
      const text = await api()
        .patch(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('v1')))
        .send({ format: 'TEXT', text: TEXT })
        .expect(200);
      expect(text.body).toMatchObject({
        format: 'TEXT',
        media: null,
        text: TEXT,
      });
      expect(
        await prisma.mediaFile.findUnique({ where: { id: second } }),
      ).toBeNull();

      const third = await upload('v1');
      await api()
        .patch(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('v1')))
        .send({ format: 'VOICE', mediaId: third, consentMedia: true })
        .expect(200);
      await api()
        .delete(`/api/v1/me/prayer-requests/${req}/testimony`)
        .set(bearer(t('v1')))
        .expect(200);
      expect(
        await prisma.mediaFile.findUnique({ where: { id: third } }),
      ).toBeNull();
    });
  });
});

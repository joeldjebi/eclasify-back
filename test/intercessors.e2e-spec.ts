import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { TokenService } from '../src/auth/token.service';
import { PrayerRetentionService } from '../src/prayer/prayer-retention.service';
import { PushNotifyService } from '../src/push/push-notify.service';
import { IntercessionReminderService } from '../src/prayer/intercession/intercession-reminder.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { loginSuperAdmin, randomCiPhone } from './helpers';

/**
 * Intercesseurs : candidature, validation par le Super Admin, demandes envoyées aux intercesseurs
 * (consentement, texte complet, anonymat), engagements, limites par pays, pointage, rappels,
 * exaucement. Base de test persistante : tout ce que ce fichier crée est supprimé à la fin.
 */
describe('Intercesseurs (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Int${Date.now()}`;
  const PLAIN = `Secret-${tag}-guerison-de-mon-pere`;

  let superAdmin: string;
  let countryId: string;
  let originalLimits: {
    intercessorsPerRequestMax: number;
    requestsPerIntercessorMax: number;
    prayerDeleteCooldownDays: number;
    wallAutoPublish: boolean;
  };
  let org: { id: string };
  const users: Record<string, { id: string; token: string; phone: string }> =
    {};
  const createdUserIds: string[] = [];
  const t = (k: string) => users[k].token;
  const profileIds: Record<string, string> = {};

  const makeUser = async (
    key: string,
    firstName: string,
    withCountry = true,
  ) => {
    const phone = `+225${randomCiPhone()}`;
    const u = await prisma.user.create({
      data: {
        phone,
        firstName,
        lastName: 'Nomcomplet',
        countryId: withCountry ? countryId : undefined,
      },
    });
    createdUserIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken, phone };
  };

  const setLimits = (perRequest: number, perIntercessor: number) =>
    prisma.country.update({
      where: { id: countryId },
      data: {
        intercessorsPerRequestMax: perRequest,
        requestsPerIntercessorMax: perIntercessor,
      },
    });

  /** Postule puis fait valider par le Super Admin (par l'API). */
  const becomeIntercessor = async (key: string, name: string) => {
    const res = await api()
      .post('/api/v1/me/intercessor')
      .set(bearer(t(key)))
      .send({ displayName: name, bio: `Bio de ${name}` })
      .expect(201);
    profileIds[key] = res.body.id as string;
    await api()
      .patch(`/api/v1/admin/intercessors/${profileIds[key]}/status`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
  };

  const send = (key: string, body: Record<string, unknown>) =>
    api()
      .post('/api/v1/me/prayer-requests')
      .set(bearer(t(key)))
      .send({
        text: PLAIN,
        toIntercessors: true,
        intercessorConsent: true,
        ...body,
      });

  const commit = (
    key: string,
    requestId: string,
    body: Record<string, unknown> = {},
  ) =>
    api()
      .post(`/api/v1/intercession/requests/${requestId}/commit`)
      .set(bearer(t(key)))
      .send({
        mode: 'DAILY',
        days: 3,
        times: ['18:00', '07:00'],
        note: 'Je prie pour vous',
        ...body,
      });

  const mineView = (key: string, id: string) =>
    api()
      .get(`/api/v1/me/prayer-requests/${id}`)
      .set(bearer(t(key)))
      .expect(200);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    const country = await prisma.country.findUniqueOrThrow({
      where: { iso2: 'CI' },
    });
    countryId = country.id;
    originalLimits = {
      intercessorsPerRequestMax: country.intercessorsPerRequestMax,
      requestsPerIntercessorMax: country.requestsPerIntercessorMax,
      prayerDeleteCooldownDays: country.prayerDeleteCooldownDays,
      wallAutoPublish: country.wallAutoPublish,
    };
    await setLimits(10, 15);
    // Mur sans église : validation manuelle du Super Admin pour les parcours de modération ;
    // la publication automatique est testée à part (fin du groupe « Mur de prière »)
    await prisma.country.update({
      where: { id: countryId },
      data: { wallAutoPublish: false },
    });

    for (const [k, n] of [
      ['pastor', 'Paul'],
      ['f1', 'Zacharie'],
      ['f2', 'Ruth'],
      ['f3', 'Eli'],
      ['f4', 'Fanny'],
      ['f5', 'Felix'],
      ['f6', 'Fabrice'],
      ['f7', 'Fatou'],
      ['f8', 'Fidèle'],
      ['f9', 'Noé'],
      ['f10', 'Nadia'],
      ['a', 'Aaron'],
      ['b', 'Barnabas'],
      ['c', 'Caleb'],
      ['d', 'Daniel'],
      ['e', 'Esther'],
      ['g', 'Gad'],
      ['pending', 'Pierre'],
      ['w1', 'Wilfried'],
      ['w2', 'Wendy'],
    ])
      await makeUser(k, n);
    await makeUser('nocountry', 'Nina', false);

    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(t('pastor')))
      .send({ country: 'CI', name: `${tag} Église` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${created.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    org = { id: created.body.id as string };
  });

  afterAll(async () => {
    try {
      await prisma.country.update({
        where: { id: countryId },
        data: originalLimits,
      });
      await prisma.prayerWallPost.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.prayerRequest.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.intercessorProfile.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.prayerRequestPenalty.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      await prisma.branchRole.deleteMany({
        where: { branch: { organizationId: org?.id } },
      });
      await prisma.branch.deleteMany({ where: { organizationId: org?.id } });
      await prisma.organization.deleteMany({ where: { id: org?.id } });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    } catch (error) {
      console.warn(`Nettoyage incomplet : ${String(error)}`);
    }
    await app.close();
  });

  describe('Candidature et validation', () => {
    it('postule (PENDING), refuse un doublon, un lien non https et un compte sans pays', async () => {
      const res = await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('pending')))
        .send({ displayName: 'Frère Pierre', bio: 'Je prie chaque matin.' })
        .expect(201);
      profileIds.pending = res.body.id as string;
      expect(res.body).toMatchObject({
        displayName: 'Frère Pierre',
        status: 'PENDING',
        country: { iso2: 'CI' },
        stats: { activeCommitments: 0 },
      });
      await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('pending')))
        .send({ displayName: 'Autre', bio: 'x' })
        .expect(409);
      await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('nocountry')))
        .send({ displayName: 'Nina', bio: 'x' })
        .expect(400);
      await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('g')))
        .send({
          displayName: 'Gad',
          bio: 'x',
          photoUrl: 'http://exemple.com/a.png',
        })
        .expect(400);
      await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('g')))
        .send({ displayName: 'Gad', bio: 'x'.repeat(501) })
        .expect(400);
    });

    it('un profil non validé n’accède pas aux sujets (403)', async () => {
      await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('pending')))
        .expect(403);
      await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('f1')))
        .expect(403);
    });

    it('le Super Admin liste, filtre, refuse (motif obligatoire) puis valide', async () => {
      const list = await api()
        .get('/api/v1/admin/intercessors')
        .query({ status: 'PENDING', q: 'Pierre' })
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).toContain(
        profileIds.pending,
      );
      expect(list.body).toMatchObject({ page: 1, limit: 20 });
      await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.pending}/status`)
        .set(bearer(t('f1')))
        .send({ status: 'VERIFIED' })
        .expect(403);
      await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.pending}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED' })
        .expect(400);
      const rejected = await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.pending}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED', note: 'Profil incomplet' })
        .expect(200);
      expect(rejected.body.status).toBe('REJECTED');
      const mine = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('pending')))
        .expect(200);
      expect(mine.body).toMatchObject({
        status: 'REJECTED',
        verificationNote: 'Profil incomplet',
      });
      // Se corriger repasse en attente
      const fixed = await api()
        .patch('/api/v1/me/intercessor')
        .set(bearer(t('pending')))
        .send({ bio: 'Je prie chaque matin à 5 h.' })
        .expect(200);
      expect(fixed.body.status).toBe('PENDING');
    });

    it('modifier bio et photo ne demande pas de nouvelle validation et date la modification', async () => {
      await becomeIntercessor('a', 'Frère Aaron');
      const res = await api()
        .patch('/api/v1/me/intercessor')
        .set(bearer(t('a')))
        .send({ bio: 'Nouvelle présentation' })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'VERIFIED',
        bio: 'Nouvelle présentation',
      });
      expect(res.body.profileUpdatedAt).not.toBeNull();
      const detail = await api()
        .get(`/api/v1/admin/intercessors/${profileIds.a}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.profileUpdatedAt).not.toBeNull();
      expect(detail.body.stats.commitments).toEqual({
        ACTIVE: 0,
        COMPLETED: 0,
        WITHDRAWN: 0,
      });
    });
  });

  describe('Demande envoyée aux intercesseurs', () => {
    it('exige un destinataire, le consentement, une église pour le mur et le recontact', async () => {
      await send('f1', { toIntercessors: false }).expect(400);
      await send('f1', { intercessorConsent: false }).expect(400);
      await send('f1', { intercessorConsent: undefined }).expect(400);
      await send('f1', {
        toIntercessors: false,
        intercessorConsent: undefined,
        shareOnWall: true,
        wallText: 'Prions',
      }).expect(400);
      await send('f1', { contactMe: true, contactChannel: 'CALL' }).expect(400);
      await send('nocountry', {}).expect(400);
    });

    it('chiffre le texte, enregistre le consentement et laisse l’église hors jeu', async () => {
      const res = await send('f1', {}).expect(201);
      const row = await prisma.prayerRequest.findUniqueOrThrow({
        where: { id: res.body.id as string },
      });
      expect(row).toMatchObject({
        organizationId: null,
        toIntercessors: true,
        countryId,
      });
      expect(row.intercessorConsentAt).not.toBeNull();
      expect(row.textEnc).not.toContain('Secret');
      expect(res.body.toIntercessors).toBe(true);
      // Aucune église : le pasteur ne la voit pas
      await api()
        .get(`/api/v1/prayer-requests/${res.body.id}`)
        .set(bearer(t('pastor')))
        .expect(404);
    });

    it('église seule : comportement inchangé ; église + intercesseurs : les deux la voient', async () => {
      const churchOnly = await send('f1', {
        organizationId: org.id,
        toIntercessors: false,
        intercessorConsent: undefined,
      }).expect(201);
      const both = await send('f1', { organizationId: org.id }).expect(201);
      await api()
        .get(`/api/v1/prayer-requests/${churchOnly.body.id}`)
        .set(bearer(t('pastor')))
        .expect(200);
      const detail = await api()
        .get(`/api/v1/prayer-requests/${both.body.id}`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(detail.body.text).toBe(PLAIN);
      // La demande « église seule » n'est pas ouverte aux intercesseurs
      await api()
        .get(`/api/v1/intercession/requests/${churchOnly.body.id}`)
        .set(bearer(t('a')))
        .expect(404);
      const open = await api()
        .get('/api/v1/intercession/requests/' + both.body.id)
        .set(bearer(t('a')))
        .expect(200);
      expect(open.body.text).toBe(PLAIN);
    });

    it('le quota de 3 demandes par 24 h s’applique aussi', async () => {
      // f1 en a envoyé 3 ci-dessus (intercesseurs seuls, église seule, les deux)
      await send('f1', {}).expect(429);
    });
  });

  describe('Lecture par les intercesseurs', () => {
    let named: string;
    let anon: string;

    beforeAll(async () => {
      named = (await send('f2', {}).expect(201)).body.id as string;
      anon = (await send('f2', { anonymous: true }).expect(201)).body
        .id as string;
    });

    it('un intercesseur validé lit le texte complet, jamais le téléphone ni la note', async () => {
      await prisma.prayerRequest.update({
        where: { id: named },
        data: { contactMe: true, contactChannel: 'CALL' },
      });
      const list = await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('a')))
        .expect(200);
      const item = list.body.items.find((i: { id: string }) => i.id === named);
      expect(item).toMatchObject({
        text: PLAIN,
        displayName: 'Ruth',
        anonymous: false,
        committedCount: 0,
        full: false,
        status: 'RECEIVED',
      });
      const raw = JSON.stringify(list.body);
      expect(raw).not.toContain(users.f2.phone);
      expect(raw).not.toContain('contactChannel');
      expect(raw).not.toContain('contactMe');
      expect(raw).not.toContain('note');
      expect(list.body).toHaveProperty('nextCursor');
    });

    it('un fidèle anonyme n’a aucun nom pour l’intercesseur', async () => {
      const res = await api()
        .get(`/api/v1/intercession/requests/${anon}`)
        .set(bearer(t('a')))
        .expect(200);
      expect(res.body.displayName).toBe('Un fidèle');
      expect(JSON.stringify(res.body)).not.toContain('Ruth');
      expect(JSON.stringify(res.body)).not.toContain(users.f2.phone);
    });

    it('le filtre need, la lecture par l’auteur et par un non validé', async () => {
      const other = await api()
        .get('/api/v1/intercession/requests')
        .query({ need: 'other' })
        .set(bearer(t('a')))
        .expect(200);
      expect(other.body.items.length).toBeGreaterThan(0);
      await api()
        .get(`/api/v1/intercession/requests/${named}`)
        .set(bearer(t('pending')))
        .expect(403);
      await api()
        .get(`/api/v1/intercession/requests/${named}`)
        .set(bearer(t('f2')))
        .expect(403);
    });

    it('un intercesseur ne s’engage pas sur sa propre demande', async () => {
      await becomeIntercessor('f2', 'Sœur Ruth');
      await commit('f2', named).expect(403);
    });
  });

  describe('Engagements', () => {
    let reqId: string;

    beforeAll(async () => {
      await becomeIntercessor('b', 'Frère Barnabas');
      await becomeIntercessor('c', 'Frère Caleb');
      reqId = (await send('f3', {}).expect(201)).body.id as string;
    });

    it('« Je vais prier » : créneaux, statut PRAYED, vue du fidèle', async () => {
      const res = await commit('a', reqId).expect(201);
      expect(res.body).toMatchObject({
        mode: 'DAILY',
        days: 3,
        times: ['07:00', '18:00'],
        note: 'Je prie pour vous',
        status: 'ACTIVE',
        checkInsCount: 0,
        lastCheckInAt: null,
        checkedInToday: false,
        request: { id: reqId, text: PLAIN, answered: false },
      });
      expect(new Date(res.body.endsAt as string).getTime()).toBeGreaterThan(
        Date.now(),
      );
      const row = await prisma.prayerRequest.findUniqueOrThrow({
        where: { id: reqId },
      });
      expect(row).toMatchObject({ status: 'PRAYED', prayedCount: 1 });
      expect(row.lastPrayedAt).not.toBeNull();

      const view = await mineView('f3', reqId);
      expect(view.body.intercessors).toHaveLength(1);
      expect(view.body.intercessors[0]).toMatchObject({
        id: profileIds.a,
        displayName: 'Frère Aaron',
        photoUrl: null,
        organizationName: null,
        mode: 'DAILY',
        days: 3,
        times: ['07:00', '18:00'],
        note: 'Je prie pour vous',
        status: 'ACTIVE',
        inactive: false,
        checkIns: 0,
        lastCheckInAt: null,
      });
    });

    it('refuse un double engagement, valide les créneaux, et masque le sujet déjà porté', async () => {
      await commit('a', reqId).expect(409);
      await commit('b', reqId, { times: ['25:00'] }).expect(400);
      await commit('b', reqId, { times: [] }).expect(400);
      await commit('b', reqId, {
        times: ['06:00', '07:00', '08:00', '09:00'],
      }).expect(400);
      await commit('b', reqId, { days: 41 }).expect(400);
      await commit('b', reqId, { mode: 'WEEKLY' }).expect(400);
      const list = await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('a')))
        .expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(
        reqId,
      );
      const bView = await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('b')))
        .expect(200);
      const item = bView.body.items.find((i: { id: string }) => i.id === reqId);
      expect(item).toMatchObject({ committedCount: 1, full: false });
    });

    it('plusieurs intercesseurs sur un même sujet ; le fidèle les voit tous', async () => {
      await commit('b', reqId, { mode: 'ONCE', times: ['06:00'] }).expect(201);
      const view = await mineView('f3', reqId);
      expect(
        view.body.intercessors.map(
          (i: { displayName: string }) => i.displayName,
        ),
      ).toEqual(['Frère Aaron', 'Frère Barnabas']);
      expect(view.body.intercessors[1]).toMatchObject({
        mode: 'ONCE',
        days: 1,
      });
      // prayedCount = nombre total d'intercesseurs engagés
      expect(view.body).toMatchObject({
        prayedCount: 2,
        committedCount: 2,
        activeCommitments: 2,
        maxIntercessors: 10,
      });
    });

    it('modifie les créneaux, pointe un créneau ouvert, liste mes sujets', async () => {
      const mine = await api()
        .get('/api/v1/intercession/commitments')
        .set(bearer(t('a')))
        .expect(200);
      const id = mine.body.items[0].id as string;
      const upd = await api()
        .patch(`/api/v1/intercession/commitments/${id}`)
        .set(bearer(t('a')))
        .send({ times: ['05:30'], days: 5, note: null })
        .expect(200);
      expect(upd.body).toMatchObject({ times: ['05:30'], days: 5, note: null });
      await api()
        .patch(`/api/v1/intercession/commitments/${id}`)
        .set(bearer(t('a')))
        .send({ times: ['5:30'] })
        .expect(400);
      // Un autre intercesseur ne touche pas à cet engagement
      await api()
        .patch(`/api/v1/intercession/commitments/${id}`)
        .set(bearer(t('b')))
        .send({ note: 'x' })
        .expect(404);

      // Calendrier fixé autour de l'heure actuelle (pays CI : Africa/Abidjan = UTC) :
      // un créneau ouvert maintenant, un autre dans 2 h (pas encore pointable)
      const hhmm = (d: Date) => d.toISOString().slice(11, 16);
      const openSlot = hhmm(new Date());
      const laterSlot = hhmm(new Date(Date.now() + 2 * 3_600_000));
      await prisma.intercessorCommitment.update({
        where: { id },
        data: {
          times: [openSlot, laterSlot].sort(),
          startsAt: new Date(Date.now() - 86_400_000),
          endsAt: new Date(Date.now() + 2 * 86_400_000),
        },
      });
      // Sans `time` : le créneau ouvert
      const first = await api()
        .post(`/api/v1/intercession/commitments/${id}/check-in`)
        .set(bearer(t('a')))
        .expect(200);
      expect(first.body).toMatchObject({
        checkInsCount: 1,
        checkedInToday: true,
        attendance: { prayedSlots: 1 },
      });
      expect(first.body.todaySlots).toEqual(
        expect.arrayContaining([
          { time: openSlot, state: 'PRAYED', open: false },
        ]),
      );
      expect(first.body.lastCheckInAt).not.toBeNull();
      expect(first.body.attendance.days.length).toBeGreaterThan(0);
      await api()
        .post(`/api/v1/intercession/commitments/${id}/check-in`)
        .set(bearer(t('a')))
        .send({ time: openSlot })
        .expect(409);
      // Un créneau à venir (ou déjà passé de plus de 3 h) ne se pointe pas d'avance
      await api()
        .post(`/api/v1/intercession/commitments/${id}/check-in`)
        .set(bearer(t('a')))
        .send({ time: laterSlot })
        .expect(400);
      await api()
        .post(`/api/v1/intercession/commitments/${id}/check-in`)
        .set(bearer(t('a')))
        .send({ time: '9h' })
        .expect(400);
      expect(
        await prisma.intercessorCheckIn.count({ where: { commitmentId: id } }),
      ).toBe(1);
      // Le fidèle voit l'assiduité, avec le détail par jour sur la fiche seulement
      const view = await mineView('f3', reqId);
      expect(view.body.intercessors[0]).toMatchObject({
        checkIns: 1,
        attendance: { prayedSlots: 1 },
      });
      expect(view.body.intercessors[0].attendance.days).toBeDefined();
      const list = await api()
        .get('/api/v1/me/prayer-requests')
        .set(bearer(t('f3')))
        .expect(200);
      const inList = list.body.items.find(
        (i: { id: string }) => i.id === reqId,
      );
      expect(inList.intercessors[0].attendance.prayedSlots).toBe(1);
      expect(inList.intercessors[0].attendance.days).toBeUndefined();
      // Assiduité globale sur le profil et chez le Super Admin
      const profile = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('a')))
        .expect(200);
      expect(profile.body.stats.attendance.prayedSlots).toBe(1);
      expect(profile.body.stats).toHaveProperty('attendanceRate');
      const admin = await api()
        .get(`/api/v1/admin/intercessors/${profileIds.a}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(admin.body.stats.attendance.prayedSlots).toBe(1);
    });

    it('le retrait libère la place et le fidèle ne voit plus cet intercesseur', async () => {
      const mine = await api()
        .get('/api/v1/intercession/commitments')
        .set(bearer(t('b')))
        .expect(200);
      const id = mine.body.items[0].id as string;
      await api()
        .delete(`/api/v1/intercession/commitments/${id}`)
        .set(bearer(t('b')))
        .expect(200);
      const view = await mineView('f3', reqId);
      expect(view.body.intercessors).toHaveLength(1);
      // Le retrait volontaire décompte l'intercesseur (la suspension ne le ferait pas)
      expect(view.body.prayedCount).toBe(1);
      expect(
        (
          await prisma.intercessorCommitment.findUniqueOrThrow({
            where: { id },
          })
        ).endReason,
      ).toBe('WITHDRAWN');
      // Retiré : il peut se réengager plus tard
      await commit('b', reqId, { mode: 'ONCE', times: ['06:00'] }).expect(201);
      const again = await prisma.intercessorCommitment.count({
        where: { requestId: reqId, intercessorId: profileIds.b },
      });
      expect(again).toBe(1);
      expect((await mineView('f3', reqId)).body.prayedCount).toBe(2);
    });
  });

  describe('Limites par pays', () => {
    afterAll(() => setLimits(10, 15));

    it('le réglage du Super Admin est borné de 1 à 100', async () => {
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ intercessorsPerRequestMax: 0 })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ requestsPerIntercessorMax: 101 })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ prayerDeleteCooldownDays: 91 })
        .expect(400);
      const ok = await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ intercessorsPerRequestMax: 2, requestsPerIntercessorMax: 15 })
        .expect(200);
      expect(ok.body).toMatchObject({
        intercessorsPerRequestMax: 2,
        requestsPerIntercessorMax: 15,
      });
    });

    it('par sujet : jamais plus que la limite, même en concurrence', async () => {
      await becomeIntercessor('d', 'Frère Daniel');
      await becomeIntercessor('e', 'Sœur Esther');
      await setLimits(2, 15);
      const id = (await send('f2', {}).expect(201)).body.id as string;
      const results = await Promise.all(
        ['c', 'd', 'e'].map((k) =>
          commit(k, id, { mode: 'ONCE', times: ['21:00'] }),
        ),
      );
      const codes = results.map((r) => r.status).sort();
      expect(codes).toEqual([201, 201, 409]);
      expect(
        await prisma.intercessorCommitment.count({
          where: { requestId: id, status: 'ACTIVE' },
        }),
      ).toBe(2);
      const loser = ['c', 'd', 'e'][results.findIndex((r) => r.status === 409)];
      const list = await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t(loser)))
        .expect(200);
      expect(
        list.body.items.find((i: { id: string }) => i.id === id),
      ).toMatchObject({ committedCount: 2, maxIntercessors: 2, full: true });
    });

    it('par intercesseur : jamais plus de sujets que la limite, même en concurrence', async () => {
      await setLimits(10, 1);
      await becomeIntercessor('g', 'Frère Gad');
      const r1 = (await send('f4', {}).expect(201)).body.id as string;
      const r2 = (await send('f3', {}).expect(201)).body.id as string;
      const results = await Promise.all([commit('g', r1), commit('g', r2)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(
        await prisma.intercessorCommitment.count({
          where: { intercessorId: profileIds.g, status: 'ACTIVE' },
        }),
      ).toBe(1);
    });
  });

  describe('Rappels et fin des engagements', () => {
    let reqId: string;
    let commitmentId: string;

    beforeAll(async () => {
      await setLimits(10, 15);
      reqId = (await send('f3', {}).expect(201)).body.id as string;
      const c = await prisma.intercessorCommitment.create({
        data: {
          requestId: reqId,
          intercessorId: profileIds.d,
          mode: 'DAILY',
          days: 3,
          times: ['08:00'],
          startsAt: new Date('2027-03-01T06:00:00Z'),
          endsAt: new Date('2027-03-04T00:00:00Z'),
        },
      });
      commitmentId = c.id;
    });

    it('envoie un rappel par créneau dû, jamais deux fois', async () => {
      const svc = app.get(IntercessionReminderService);
      const count = () =>
        prisma.intercessorReminder.count({ where: { commitmentId } });
      await svc.sendDueReminders(new Date('2027-03-01T07:30:00Z'));
      expect(await count()).toBe(0); // pas encore l'heure
      await svc.sendDueReminders(new Date('2027-03-01T08:05:00Z'));
      expect(await count()).toBe(1);
      const again = await svc.sendDueReminders(
        new Date('2027-03-01T08:06:00Z'),
      );
      expect(typeof again).toBe('number');
      expect(await count()).toBe(1);
      await Promise.all([
        svc.sendDueReminders(new Date('2027-03-01T08:07:00Z')),
        svc.sendDueReminders(new Date('2027-03-01T08:07:00Z')),
      ]);
      expect(await count()).toBe(1);
      await svc.sendDueReminders(new Date('2027-03-02T08:05:00Z'));
      expect(await count()).toBe(2);
    });

    it('un créneau déjà pointé n’est pas rappelé', async () => {
      const svc = app.get(IntercessionReminderService);
      await prisma.intercessorCheckIn.create({
        data: { commitmentId, localDate: '2027-03-03', time: '08:00' },
      });
      // Le pointage doit être récent pour compter : on le date à l'instant simulé
      await prisma.intercessorCheckIn.updateMany({
        where: { commitmentId },
        data: { createdAt: new Date('2027-03-03T08:00:00Z') },
      });
      await svc.sendDueReminders(new Date('2027-03-03T08:05:00Z'));
      expect(
        await prisma.intercessorReminder.count({ where: { commitmentId } }),
      ).toBe(2);
    });

    it('les engagements échus passent COMPLETED', async () => {
      const svc = app.get(IntercessionReminderService);
      await prisma.intercessorCommitment.update({
        where: { id: commitmentId },
        data: { endsAt: new Date(Date.now() - 60_000) },
      });
      const done = await svc.completeExpired();
      expect(done).toBeGreaterThanOrEqual(1);
      const c = await prisma.intercessorCommitment.findUniqueOrThrow({
        where: { id: commitmentId },
      });
      expect(c.status).toBe('COMPLETED');
      expect(c.endedAt).not.toBeNull();
    });
  });

  describe('Exaucement, suspension, signalement', () => {
    beforeAll(async () => {
      await setLimits(10, 15);
    });

    it('un sujet exaucé termine les engagements actifs et n’accepte plus personne', async () => {
      const id = (await send('f4', {}).expect(201)).body.id as string;
      await commit('c', id).expect(201);
      await commit('e', id).expect(201);
      const answered = await api()
        .post(`/api/v1/me/prayer-requests/${id}/answered`)
        .set(bearer(t('f4')))
        .expect(200);
      expect(answered.body.status).toBe('ANSWERED');
      expect(
        answered.body.intercessors.map((i: { status: string }) => i.status),
      ).toEqual(['COMPLETED', 'COMPLETED']);
      const mine = await api()
        .get('/api/v1/intercession/commitments')
        .set(bearer(t('c')))
        .expect(200);
      const item = mine.body.items.find(
        (i: { request: { id: string } }) => i.request.id === id,
      );
      expect(item).toMatchObject({
        status: 'COMPLETED',
        request: { answered: true, status: 'ANSWERED' },
      });
      await commit('d', id).expect(409);
      await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('d')))
        .expect(200)
        .then((r) =>
          expect(r.body.items.map((i: { id: string }) => i.id)).not.toContain(
            id,
          ),
        );
    });

    it('un fidèle signale un intercesseur une seule fois ; le Super Admin le voit sans lire de texte', async () => {
      await api()
        .post(`/api/v1/intercessors/${profileIds.d}/report`)
        .set(bearer(t('f3')))
        .send({ reason: 'Message déplacé' })
        .expect(201);
      await api()
        .post(`/api/v1/intercessors/${profileIds.d}/report`)
        .set(bearer(t('f3')))
        .send({ reason: 'Encore' })
        .expect(409);
      await api()
        .post(`/api/v1/intercessors/${profileIds.d}/report`)
        .set(bearer(t('d')))
        .send({ reason: 'Moi-même' })
        .expect(400);
      const detail = await api()
        .get(`/api/v1/admin/intercessors/${profileIds.d}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.reports).toHaveLength(1);
      expect(detail.body.reports[0]).toMatchObject({
        reason: 'Message déplacé',
      });
      expect(JSON.stringify(detail.body)).not.toContain('Secret');
      const stats = await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(superAdmin))
        .expect(200);
      expect(stats.body.intercessors).toMatchObject({
        byStatus: expect.any(Object) as unknown,
        reports: expect.any(Number) as unknown,
      });
      expect(JSON.stringify(stats.body)).not.toContain('Secret');
    });

    it('la suspension retire les engagements actifs mais le fidèle garde l’historique marqué inactif', async () => {
      const id = (await send('f5', {}).expect(201)).body.id as string;
      await commit('e', id, { mode: 'ONCE', times: ['21:00'] }).expect(201);
      await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.e}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED' })
        .expect(400);
      const res = await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.e}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', note: 'Comportement inapproprié' })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'SUSPENDED',
        stats: { commitments: { ACTIVE: 0 } },
      });
      const view = await mineView('f5', id);
      expect(view.body.intercessors[0]).toMatchObject({
        displayName: 'Sœur Esther',
        status: 'WITHDRAWN',
        inactive: true,
      });
      await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('e')))
        .expect(403);
      // Réactivation
      await api()
        .patch(`/api/v1/admin/intercessors/${profileIds.e}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      await api()
        .get('/api/v1/intercession/requests')
        .set(bearer(t('e')))
        .expect(200);
    });

    it('le Super Admin ne lit jamais le texte d’une demande', async () => {
      const row = await prisma.prayerRequest.findFirstOrThrow({
        where: { userId: users.f2.id, toIntercessors: true },
      });
      await api()
        .get(`/api/v1/prayer-requests/${row.id}`)
        .set(bearer(superAdmin))
        .expect((r) => expect([403, 404]).toContain(r.status));
      await api()
        .get(`/api/v1/intercession/requests/${row.id}`)
        .set(bearer(superAdmin))
        .expect(403);
    });
  });

  describe('Suppression d’un sujet porté, sanction, endReason', () => {
    afterAll(() =>
      prisma.country.update({
        where: { id: countryId },
        data: {
          prayerDeleteCooldownDays: originalLimits.prayerDeleteCooldownDays,
        },
      }),
    );

    it('avertit avant de supprimer, conserve l’historique, notifie et sanctionne', async () => {
      await setLimits(10, 15);
      await api()
        .patch(`/api/v1/admin/countries/${countryId}`)
        .set(bearer(superAdmin))
        .send({ prayerDeleteCooldownDays: 5 })
        .expect(200);
      const id = (await send('f6', {}).expect(201)).body.id as string;
      await commit('c', id).expect(201);
      const view = await mineView('f6', id);
      expect(view.body).toMatchObject({
        activeCommitments: 1,
        committedCount: 1,
        deletePenaltyDays: 5,
      });
      const warn = await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('f6')))
        .expect(409);
      expect(warn.body.message).toContain('5 jours');
      expect(warn.body).toMatchObject({
        errorCode: 'INTERCESSORS_ACTIVE',
        activeCommitments: 1,
        penaltyDays: 5,
      });
      const en = await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .set({ ...bearer(t('f6')), 'Accept-Language': 'en' })
        .expect(409);
      expect(en.body.message).toContain('5 days');
      expect(await prisma.prayerRequest.count({ where: { id } })).toBe(1);

      const done = await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .query({ confirm: 'true' })
        .set(bearer(t('f6')))
        .expect(200);
      expect(done.body.deleted).toBe(true);
      expect(done.body.blockedUntil).not.toBeNull();

      // L'historique de l'intercesseur est conservé, sans sujet
      const mine = await api()
        .get('/api/v1/intercession/commitments')
        .set(bearer(t('c')))
        .expect(200);
      const gone = mine.body.items.find(
        (i: { requestRemoved: boolean; endReason: string }) =>
          i.requestRemoved && i.endReason === 'REQUEST_DELETED',
      );
      expect(gone).toMatchObject({
        status: 'COMPLETED',
        request: null,
        requestRemoved: true,
      });

      // Sanction : plus de demande avant la date
      const blocked = await send('f6', {}).expect(403);
      expect(blocked.body.message).toMatch(
        /^Vous pourrez envoyer une nouvelle demande le \d{2}\/\d{2}\/\d{4}\.$/,
      );
      expect(blocked.body).toMatchObject({
        errorCode: 'PRAYER_BLOCKED',
        blockedUntil: done.body.blockedUntil,
      });
      const enBlocked = await api()
        .post('/api/v1/me/prayer-requests')
        .set({ ...bearer(t('f6')), 'Accept-Language': 'en' })
        .send({ text: PLAIN, toIntercessors: true, intercessorConsent: true })
        .expect(403);
      expect(enBlocked.body.message).toMatch(
        /^You’ll be able to send a new request on /,
      );
      const elig = await api()
        .get('/api/v1/me/prayer-requests/eligibility')
        .set(bearer(t('f6')))
        .expect(200);
      expect(elig.body).toEqual({
        blockedUntil: done.body.blockedUntil,
        remainingToday: 0,
      });
      const list = await api()
        .get('/api/v1/me/prayer-requests')
        .set(bearer(t('f6')))
        .expect(200);
      expect(list.body.blockedUntil).toBe(done.body.blockedUntil);

      // Visible du Super Admin
      const stats = await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(superAdmin))
        .expect(200);
      expect(stats.body.requests.activePenalties).toBeGreaterThanOrEqual(1);
      const pen = await api()
        .get('/api/v1/admin/prayer/penalties')
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        pen.body.items.map((p: { user: { id: string } }) => p.user.id),
      ).toContain(users.f6.id);
    });

    it('supprimer sans engagement actif, clore ou exaucer ne sanctionne pas', async () => {
      const id = (await send('f7', {}).expect(201)).body.id as string;
      const del = await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('f7')))
        .expect(200);
      expect(del.body.blockedUntil).toBeNull();
      const elig = await api()
        .get('/api/v1/me/prayer-requests/eligibility')
        .set(bearer(t('f7')))
        .expect(200);
      expect(elig.body).toEqual({ blockedUntil: null, remainingToday: 2 });
      // Exaucé avec un engagement actif : aucune sanction pour f4 (sujet exaucé plus haut)
      const f4 = await api()
        .get('/api/v1/me/prayer-requests/eligibility')
        .set(bearer(t('f4')))
        .expect(200);
      expect(f4.body.blockedUntil).toBeNull();
    });

    it('la purge de conservation termine les engagements actifs en EXPIRED', async () => {
      await setLimits(10, 15);
      const id = (await send('f7', {}).expect(201)).body.id as string;
      await commit('d', id).expect(201);
      await prisma.prayerRequest.update({
        where: { id },
        data: {
          status: 'ANSWERED',
          lastActivityAt: new Date(Date.now() - 400 * 86_400_000),
        },
      });
      await app.get(PrayerRetentionService).cleanup();
      expect(await prisma.prayerRequest.count({ where: { id } })).toBe(0);
      const c = await prisma.intercessorCommitment.findFirstOrThrow({
        where: { intercessorId: profileIds.d, requestId: null },
        orderBy: { createdAt: 'desc' },
      });
      expect(c).toMatchObject({ status: 'COMPLETED', endReason: 'EXPIRED' });
    });
  });

  describe('Programme, historique et notification à chaque prière', () => {
    let reqId: string;
    let commitmentId: string;
    let push: jest.SpyInstance;
    const tzTimes = (times: string[]) =>
      prisma.intercessorCommitment.update({
        where: { id: commitmentId },
        data: {
          times,
          startsAt: new Date(Date.now() - 86_400_000),
          endsAt: new Date(Date.now() + 2 * 86_400_000),
        },
      });
    // Créneaux dans la fenêtre de pointage (de 30 min avant à 3 h après) : le test suit l'horloge
    const hhmm = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60_000).toISOString().slice(11, 16);
    const [s1, s2, s3, s4] = [hhmm(40), hhmm(30), hhmm(20), hhmm(10)];
    const checkIn = (time: string) =>
      api()
        .post(`/api/v1/intercession/commitments/${commitmentId}/check-in`)
        .set(bearer(t('a')))
        .send({ time });

    beforeAll(async () => {
      await setLimits(10, 15);
      reqId = (await send('f8', {}).expect(201)).body.id as string;
      const res = await commit('a', reqId).expect(201);
      commitmentId = res.body.id as string;
      await tzTimes([s1, s2, s3, s4, '23:59']);
      push = jest
        .spyOn(app.get(PushNotifyService), 'notifyUsers')
        .mockResolvedValue(undefined);
    });

    afterAll(() => push.mockRestore());

    it('expose le programme : nextSlotAt (UTC) et notifyOnPrayer', async () => {
      const view = await mineView('f8', reqId);
      expect(view.body.notifyOnPrayer).toBe(true);
      const slot = view.body.intercessors[0];
      expect(slot).toMatchObject({ mode: 'DAILY', timezone: 'Africa/Abidjan' });
      expect(new Date(slot.nextSlotAt as string).getTime()).toBeGreaterThan(
        Date.now(),
      );
      const list = await api()
        .get('/api/v1/me/prayer-requests')
        .set(bearer(t('f8')))
        .expect(200);
      expect(list.body.items[0].intercessors[0].nextSlotAt).toBe(
        slot.nextSlotAt,
      );
    });

    it('notifie le fidèle à chaque prière pointée, sans contenu de prière', async () => {
      push.mockClear();
      await checkIn(s1).expect(200);
      expect(push).toHaveBeenCalledTimes(1);
      const [ids, payload] = push.mock.calls[0] as [
        string[],
        Record<string, string>,
      ];
      expect(ids).toEqual([users.f8.id]);
      expect(payload).toMatchObject({
        title: 'On vient de prier pour vous',
        body: 'Frère Aaron a prié pour votre sujet.',
        titleEn: 'Someone just prayed for you',
        bodyEn: 'Frère Aaron prayed for your request.',
        route: `eclesify://app/prayer/requests/${reqId}`,
        dataType: 'intercession',
      });
      expect(JSON.stringify(payload)).not.toContain('Secret');
    });

    it('la préférence de notification est réservée à l’auteur et respectée', async () => {
      await api()
        .patch(`/api/v1/me/prayer-requests/${reqId}/notifications`)
        .set(bearer(t('f1')))
        .send({ notifyOnPrayer: false })
        .expect(404);
      await api()
        .patch(`/api/v1/me/prayer-requests/${reqId}/notifications`)
        .set(bearer(t('f8')))
        .send({ notifyOnPrayer: 'non' })
        .expect(400);
      const off = await api()
        .patch(`/api/v1/me/prayer-requests/${reqId}/notifications`)
        .set(bearer(t('f8')))
        .send({ notifyOnPrayer: false })
        .expect(200);
      expect(off.body).toMatchObject({ id: reqId, notifyOnPrayer: false });
      expect(off.body.intercessors).toHaveLength(1);
      push.mockClear();
      await checkIn(s2).expect(200);
      expect(push).not.toHaveBeenCalled();
      await api()
        .patch(`/api/v1/me/prayer-requests/${reqId}/notifications`)
        .set(bearer(t('f8')))
        .send({ notifyOnPrayer: true })
        .expect(200);
      await checkIn(s3).expect(200);
      expect(push).toHaveBeenCalledTimes(1);
    });

    it('l’historique est antichronologique, paginé et réservé à l’auteur', async () => {
      const full = await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .set(bearer(t('f8')))
        .expect(200);
      const types = full.body.items.map((i: { type: string }) => i.type);
      expect(types.filter((x: string) => x === 'PRAYED')).toHaveLength(3);
      expect(types[types.length - 1]).toBe('COMMITTED');
      const times = full.body.items.map((i: { at: string }) =>
        new Date(i.at).getTime(),
      );
      expect([...times].sort((x, y) => y - x)).toEqual(times);
      expect(full.body.nextBefore).toBeNull();
      expect(full.body.items[0]).toMatchObject({
        type: 'PRAYED',
        intercessor: {
          id: profileIds.a,
          displayName: 'Frère Aaron',
          photoUrl: null,
        },
        slot: { time: s3 },
        endReason: null,
      });
      expect(Object.keys(full.body.items[0].intercessor).sort()).toEqual([
        'displayName',
        'id',
        'photoUrl',
      ]);
      expect(JSON.stringify(full.body)).not.toContain('Secret');

      const p1 = await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .query({ limit: 2 })
        .set(bearer(t('f8')))
        .expect(200);
      expect(p1.body.items).toHaveLength(2);
      expect(p1.body.nextBefore).not.toBeNull();
      const p2 = await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .query({ limit: 50, before: p1.body.nextBefore })
        .set(bearer(t('f8')))
        .expect(200);
      expect(p2.body.items.length).toBe(full.body.items.length - 2);
      await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .query({ limit: 51 })
        .set(bearer(t('f8')))
        .expect(400);
      await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .set(bearer(t('f1')))
        .expect(404);
    });

    it('pas de push ni de prochain créneau quand le sujet est clos ; la fin figure à l’historique', async () => {
      await prisma.prayerRequest.update({
        where: { id: reqId },
        data: { status: 'CLOSED' },
      });
      push.mockClear();
      await checkIn(s4).expect(200);
      expect(push).not.toHaveBeenCalled();
      const view = await mineView('f8', reqId);
      expect(view.body.intercessors[0].nextSlotAt).toBeNull();
      await prisma.intercessorCommitment.update({
        where: { id: commitmentId },
        data: { status: 'COMPLETED', endedAt: new Date(), endReason: 'CLOSED' },
      });
      const log = await api()
        .get(`/api/v1/me/prayer-requests/${reqId}/prayer-log`)
        .set(bearer(t('f8')))
        .expect(200);
      expect(log.body.items[0]).toMatchObject({
        type: 'ENDED',
        endReason: 'CLOSED',
        slot: null,
      });
    });
  });

  describe('Mur de prière : demandes aux intercesseurs sans église', () => {
    const WALL = `Priez pour la guérison ${tag}`;
    let postId: string;
    let reqId: string;
    let orgPostId: string;
    const wall = (query: Record<string, string> = {}) =>
      api()
        .get('/api/v1/prayer-wall')
        .query(query)
        .set(bearer(t('f1')))
        .expect(200);
    const ids = (res: { body: { items: { id: string }[] } }) =>
      res.body.items.map((i) => i.id);

    afterAll(async () => {
      await prisma.prayerWallReport.deleteMany({
        where: { postId: { in: [postId, orgPostId].filter(Boolean) } },
      });
    });

    it('refuse le mur sans église ni intercesseurs, accepte le mur pour les intercesseurs seuls', async () => {
      await send('f9', {
        toIntercessors: false,
        intercessorConsent: undefined,
        shareOnWall: true,
        wallText: WALL,
      }).expect(400);
      const res = await send('f9', {
        shareOnWall: true,
        wallText: WALL,
      }).expect(201);
      reqId = res.body.id as string;
      postId = res.body.wallPost.id as string;
      expect(res.body.wallPost.status).toBe('PENDING');
      const row = await prisma.prayerWallPost.findUniqueOrThrow({
        where: { id: postId },
      });
      expect(row).toMatchObject({ organizationId: null, requestId: reqId });
      const view = await mineView('f9', reqId);
      expect(view.body.wallPost).toMatchObject({
        status: 'PENDING',
        organization: null,
        toIntercessors: true,
        intercessorsCount: 0,
      });
      const mine = await api()
        .get('/api/v1/prayer-wall/mine')
        .set(bearer(t('f9')))
        .expect(200);
      expect(mine.body.items[0]).toMatchObject({
        organization: null,
        toIntercessors: true,
        intercessorsCount: 0,
      });
    });

    it('invisible tant qu’il est en attente ; l’église ne peut pas le modérer', async () => {
      expect(ids(await wall({ scope: 'intercessors' }))).not.toContain(postId);
      await api()
        .patch(`/api/v1/prayer-wall/${postId}/moderation`)
        .set(bearer(t('pastor')))
        .send({ action: 'approve' })
        .expect(404);
    });

    it('le Super Admin voit la file (texte public seulement) et le compteur', async () => {
      const res = await api()
        .get('/api/v1/admin/prayer-wall/pending')
        .set(bearer(superAdmin))
        .expect(200);
      const item = res.body.items.find((i: { id: string }) => i.id === postId);
      expect(item).toMatchObject({
        text: WALL,
        anonymous: false,
        displayName: 'Noé',
        intercessorsCount: 0,
      });
      expect(item).toHaveProperty('countryName');
      expect(item).toHaveProperty('createdAt');
      expect(res.body.total).toBeGreaterThanOrEqual(1);
      expect(res.body).toHaveProperty('nextCursor');
      expect(JSON.stringify(res.body)).not.toContain('Secret');
      await api()
        .get('/api/v1/admin/prayer-wall/pending')
        .set(bearer(t('f1')))
        .expect(403);
      const stats = await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(superAdmin))
        .expect(200);
      expect(stats.body.wallPendingIntercessors).toBeGreaterThanOrEqual(1);
    });

    it('la modération par le Super Admin exige un motif de refus, puis publie', async () => {
      const spy = jest
        .spyOn(app.get(PushNotifyService), 'notifyUsers')
        .mockResolvedValue(undefined);
      await api()
        .patch(`/api/v1/admin/prayer-wall/${postId}/moderation`)
        .set(bearer(t('f1')))
        .send({ action: 'approve' })
        .expect(403);
      await api()
        .patch(`/api/v1/admin/prayer-wall/${postId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'reject' })
        .expect(400);
      const ok = await api()
        .patch(`/api/v1/admin/prayer-wall/${postId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'approve' })
        .expect(200);
      expect(ok.body).toEqual({ id: postId, status: 'APPROVED' });
      expect(
        await prisma.auditLog.count({
          where: {
            entityId: postId,
            action: 'prayer_wall.admin.approve',
          },
        }),
      ).toBe(1);
      // Le fidèle est notifié de la décision, sans le texte de la publication
      const post = await prisma.prayerWallPost.findUniqueOrThrow({
        where: { id: postId },
        select: { userId: true, requestId: true, text: true },
      });
      const calls = spy.mock.calls.filter(
        ([, p]) => p.title === 'Publiée sur le mur',
      );
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toEqual([post.userId]);
      expect(calls[0][1].route).toBe(
        `eclesify://app/prayer/requests/${post.requestId}`,
      );
      expect(JSON.stringify(calls[0][1])).not.toContain(post.text);
      // Les tentatives refusées (403, 400) n'ont rien envoyé
      expect(
        spy.mock.calls.filter(([, p]) => p.title === 'Publication non retenue'),
      ).toHaveLength(0);
      spy.mockRestore();
    });

    it('apparaît sur le mur avec le nombre d’intercesseurs ; le filtre église l’exclut', async () => {
      await commit('a', reqId).expect(201);
      const list = await wall({ scope: 'intercessors' });
      const item = list.body.items.find((i: { id: string }) => i.id === postId);
      expect(item).toMatchObject({
        text: WALL,
        organization: null,
        toIntercessors: true,
        intercessorsCount: 1,
        displayName: 'Noé',
      });
      expect(ids(await wall())).toContain(postId);
      expect(ids(await wall({ organizationId: org.id }))).not.toContain(postId);
      await wall({ scope: 'intercessors', organizationId: org.id }).catch(
        () => undefined,
      );
      await api()
        .get('/api/v1/prayer-wall')
        .query({ scope: 'intercessors', organizationId: org.id })
        .set(bearer(t('f1')))
        .expect(400);
      await api()
        .get('/api/v1/prayer-wall')
        .query({ scope: 'autre' })
        .set(bearer(t('f1')))
        .expect(400);
    });

    it('église + intercesseurs : l’église modère, le Super Admin ne le peut pas', async () => {
      const res = await send('f10', {
        organizationId: org.id,
        shareOnWall: true,
        wallText: `Merci de prier ${tag}`,
        wallAnonymous: true,
      }).expect(201);
      orgPostId = res.body.wallPost.id as string;
      await api()
        .patch(`/api/v1/admin/prayer-wall/${orgPostId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'approve' })
        .expect(404);
      await api()
        .patch(`/api/v1/prayer-wall/${orgPostId}/moderation`)
        .set(bearer(t('pastor')))
        .send({ action: 'approve' })
        .expect(200);
      const item = (await wall({ organizationId: org.id })).body.items.find(
        (i: { id: string }) => i.id === orgPostId,
      );
      expect(item).toMatchObject({
        organization: { id: org.id },
        toIntercessors: true,
        intercessorsCount: 0,
        displayName: 'Anonyme',
      });
      expect(ids(await wall({ scope: 'intercessors' }))).not.toContain(
        orgPostId,
      );
    });

    it('« Je prie », signalements et masquage automatique fonctionnent sans église', async () => {
      const prayed = await api()
        .post(`/api/v1/prayer-wall/${postId}/pray`)
        .set(bearer(t('f1')))
        .expect((r) => expect([200, 201]).toContain(r.status));
      expect(prayed.body).toMatchObject({ prayed: true, prayCount: 1 });
      for (const k of ['f1', 'f2', 'f3']) {
        await api()
          .post(`/api/v1/prayer-wall/${postId}/report`)
          .set(bearer(t(k)))
          .send({ reason: 'test' })
          .expect((r) => expect([200, 201]).toContain(r.status));
      }
      expect(ids(await wall({ scope: 'intercessors' }))).not.toContain(postId);
      const row = await prisma.prayerWallPost.findUniqueOrThrow({
        where: { id: postId },
      });
      expect(row.isHidden).toBe(true);
    });

    it('supprimer la demande supprime la publication sans église', async () => {
      await api()
        .delete(`/api/v1/me/prayer-requests/${reqId}`)
        .query({ confirm: 'true' })
        .set(bearer(t('f9')))
        .expect(200);
      expect(await prisma.prayerWallPost.count({ where: { id: postId } })).toBe(
        0,
      );
    });

    describe('publication automatique (réglage du pays par le Super Admin)', () => {
      const setAuto = (value: boolean) =>
        prisma.country.update({
          where: { id: countryId },
          data: { wallAutoPublish: value },
        });
      afterAll(() => setAuto(false));

      it('activée : un résumé sans lien ni numéro est publié tout de suite', async () => {
        await setAuto(true);
        const res = await send('w1', {
          shareOnWall: true,
          wallText: 'Priez pour la guérison de ma mère',
        }).expect(201);
        expect(res.body.wallPost.status).toBe('APPROVED');
        expect(
          ids(await wall({ scope: 'intercessors', limit: '50' })),
        ).toContain(res.body.wallPost.id);
      });

      it('activée, mais un lien : en attente du Super Admin', async () => {
        await setAuto(true);
        const res = await send('w2', {
          shareOnWall: true,
          wallText: 'Priez pour moi, voir www.gagner.biz',
        }).expect(201);
        expect(res.body.wallPost.status).toBe('PENDING');
      });

      it('désactivée : en attente, même sans filtre déclenché', async () => {
        await setAuto(false);
        const res = await send('w2', {
          shareOnWall: true,
          wallText: 'Priez pour la guérison de mon père',
        }).expect(201);
        expect(res.body.wallPost.status).toBe('PENDING');
      });
    });
  });
});

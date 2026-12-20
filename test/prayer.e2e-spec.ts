import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { TokenService } from '../src/auth/token.service';
import { PrayerRetentionService } from '../src/prayer/prayer-retention.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { loginSuperAdmin, randomCiPhone } from './helpers';

/**
 * Demandes de prière privées (chiffrées, anonymat, rôles, audit, conservation) et mur de prière.
 * Base de test persistante : tout ce que ce fichier crée est supprimé à la fin.
 */
describe('Demandes de prière et mur de prière (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let baseUrl: string;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Pri${Date.now()}`;
  const PLAIN = `Secret-${tag}-guerison-de-ma-mere`;

  let superAdmin: string;
  let org: { id: string; branchId: string };
  let otherOrg: { id: string; branchId: string };
  const users: Record<string, { id: string; token: string; phone: string }> =
    {};
  const sockets: Socket[] = [];
  const createdUserIds: string[] = [];
  const t = (k: string) => users[k].token;

  const makeUser = async (key: string, firstName: string | null) => {
    const phone = `+225${randomCiPhone()}`;
    const u = await prisma.user.create({
      data: { phone, firstName, lastName: firstName ? 'Nomcomplet' : null },
    });
    createdUserIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken, phone };
  };

  const makeOrg = async (ownerKey: string, name: string) => {
    const res = await api()
      .post('/api/v1/organizations')
      .set(bearer(t(ownerKey)))
      .send({ country: 'CI', name })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${res.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const detail = await api()
      .get(`/api/v1/organizations/${res.body.id}`)
      .set(bearer(t(ownerKey)))
      .expect(200);
    return {
      id: res.body.id as string,
      branchId: detail.body.mainBranchId as string,
    };
  };

  const connect = (token: string): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const s = io(`${baseUrl}/realtime`, {
        transports: ['websocket'],
        auth: { token },
        reconnection: false,
      });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });

  const waitEvent = <T>(s: Socket, event: string) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Événement ${event} non reçu`)),
        4000,
      );
      s.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  const send = (
    key: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    api()
      .post('/api/v1/me/prayer-requests')
      .set({ ...bearer(t(key)), ...headers })
      .send({ organizationId: org.id, text: PLAIN, ...body });

  const detail = (key: string, id: string) =>
    api()
      .get(`/api/v1/prayer-requests/${id}`)
      .set(bearer(t(key)));

  let need: { slug: string } | null;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${
      (app.getHttpServer() as unknown as { address(): AddressInfo }).address()
        .port
    }`;
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);

    await makeUser('pastor', 'Paul');
    await makeUser('pastor2', 'Pierre');
    await makeUser('team', 'Tamar');
    await makeUser('outsider', 'Olivier');
    await makeUser('zac', 'Zacharie');
    await makeUser('ruth', 'Ruth');
    await makeUser('eli', 'Eli');
    await makeUser('anne', 'Anne');
    await makeUser('jean', 'Jean');
    await makeUser('flood', 'Flo');
    org = await makeOrg('pastor', `${tag} Église Prière`);
    otherOrg = await makeOrg('pastor2', `${tag} Autre Église`);
    // Rôle « Équipe de prière » attribué par l'API de gestion des membres
    await api()
      .post(`/api/v1/branches/${org.branchId}/members`)
      .set(bearer(t('pastor')))
      .send({
        country: 'CI',
        phone: users.team.phone.replace('+225', ''),
        role: 'PRAYER_TEAM',
      })
      .expect(201);
    need = await prisma.lifeNeed.findFirst({
      where: { isActive: true },
      select: { slug: true },
    });
  });

  afterAll(async () => {
    sockets.forEach((s) => s.close());
    const orgIds = [org?.id, otherOrg?.id].filter(Boolean);
    try {
      await prisma.prayerWallPost.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.prayerRequest.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      await prisma.branchRole.deleteMany({
        where: { branch: { organizationId: { in: orgIds } } },
      });
      await prisma.branch.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    } catch (error) {
      console.warn(`Nettoyage incomplet : ${String(error)}`);
    }
    await app.close();
  });

  describe('Création et validation', () => {
    it('crée une demande, répond sans fuite et chiffre le texte en base', async () => {
      const res = await send(
        'zac',
        { needSlug: need?.slug, visibility: 'PASTOR_ONLY' },
        { 'Accept-Language': 'fr' },
      ).expect(201);
      expect(res.body).toMatchObject({
        status: 'RECEIVED',
        distress: false,
        helpLines: [],
        wallPost: null,
      });
      const id = res.body.id as string;
      // Rien en clair dans la table
      const raw = await prisma.$queryRaw<{ row: string }[]>`
        SELECT row_to_json(p)::text AS row FROM prayer_requests p WHERE id = ${id}::uuid`;
      expect(raw[0].row).not.toContain(PLAIN);
      expect(raw[0].row).not.toContain('guerison');
      expect(raw[0].row).toContain('"v1.');
      // Le fidèle retrouve son texte
      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('zac')))
        .expect(200);
      expect(mine.body.text).toBe(PLAIN);
      expect(mine.body.prayedCount).toBe(0);
      expect(JSON.stringify(mine.body)).not.toMatch(/note|assigned/i);
    });

    it('refuse anonyme + recontactez-moi (400), sans canal, trop long, église ou sujet inconnus', async () => {
      const bad = await send('ruth', {
        anonymous: true,
        contactMe: true,
        contactChannel: 'CALL',
      }).expect(400);
      expect(bad.body.message).toMatch(/anonyme/);
      await send('ruth', { contactMe: true }).expect(400);
      await send('ruth', { text: 'x'.repeat(501) }).expect(400);
      await send('ruth', { organizationId: crypto.randomUUID() }).expect(404);
      await send('ruth', { needSlug: 'sujet-inexistant' }).expect(400);
      await api()
        .post('/api/v1/me/prayer-requests')
        .send({ organizationId: org.id, text: PLAIN })
        .expect(401);
    });

    it('refuse une église non vérifiée', async () => {
      const pending = await prisma.organization.create({
        data: {
          countryId: (await prisma.country.findFirstOrThrow()).id,
          name: `${tag} Non vérifiée`,
          slug: `${tag.toLowerCase()}-nv`,
        },
      });
      await send('ruth', { organizationId: pending.id }).expect(404);
      await prisma.organization.delete({ where: { id: pending.id } });
    });

    it('répond en anglais quand la requête le demande', async () => {
      const res = await send(
        'ruth',
        { anonymous: true, contactMe: true, contactChannel: 'CALL' },
        { 'Accept-Language': 'en' },
      ).expect(400);
      expect(res.body.message).toBe(
        'To be contacted, the request can’t be anonymous.',
      );
      const nope = await api()
        .get(`/api/v1/prayer-requests/${crypto.randomUUID()}`)
        .set({ ...bearer(t('team')), 'Accept-Language': 'en' })
        .expect(404);
      expect(nope.body.message).toBe('Prayer request not found.');
    });
  });

  describe('Anonymat et « recontactez-moi »', () => {
    it("n'expose ni nom ni numéro d'une demande anonyme, dans aucune réponse", async () => {
      const created = await send('eli', {
        anonymous: true,
        visibility: 'PRAYER_TEAM',
      }).expect(201);
      const id = created.body.id as string;
      const responses = [
        created.body,
        (await detail('pastor', id).expect(200)).body,
        (
          await api()
            .get(`/api/v1/organizations/${org.id}/prayer-requests`)
            .set(bearer(t('pastor')))
            .expect(200)
        ).body,
        (await detail('team', id).expect(200)).body,
      ];
      const dump = JSON.stringify(responses);
      expect(dump).not.toContain('Eli');
      expect(dump).not.toContain('Nomcomplet');
      expect(dump).not.toContain(users.eli.phone);
      expect(dump).not.toContain(users.eli.phone.replace('+225', ''));
      expect(responses[1]).toMatchObject({
        displayName: 'Un fidèle',
        phone: null,
        contactMe: false,
      });
    });

    it('ne montre le numéro que si le fidèle a autorisé le contact', async () => {
      const withContact = await send('ruth', {
        contactMe: true,
        contactChannel: 'WHATSAPP',
        visibility: 'PRAYER_TEAM',
      }).expect(201);
      const without = await send('anne', { visibility: 'PRAYER_TEAM' }).expect(
        201,
      );
      const a = (await detail('team', withContact.body.id).expect(200)).body;
      expect(a).toMatchObject({
        displayName: 'Ruth',
        phone: users.ruth.phone,
        contactChannel: 'WHATSAPP',
      });
      const b = (await detail('pastor', without.body.id).expect(200)).body;
      expect(b.displayName).toBe('Anne');
      expect(b.phone).toBeNull();
      expect(JSON.stringify(b)).not.toContain(users.anne.phone);
      expect(JSON.stringify(b)).not.toContain('Nomcomplet');
    });
  });

  describe('Visibilité par rôle, audit et Super Admin', () => {
    let pastorOnly: string;
    let teamVisible: string;

    beforeAll(async () => {
      pastorOnly = (
        await send('jean', { visibility: 'PASTOR_ONLY' }).expect(201)
      ).body.id;
      teamVisible = (
        await send('jean', { visibility: 'PRAYER_TEAM' }).expect(201)
      ).body.id;
    });

    it('PRAYER_TEAM ne lit que les demandes PRAYER_TEAM (403 sinon)', async () => {
      await detail('team', pastorOnly).expect(403);
      await detail('team', teamVisible).expect(200);
      const list = await api()
        .get(`/api/v1/organizations/${org.id}/prayer-requests`)
        .set(bearer(t('team')))
        .expect(200);
      const ids = (list.body.items as { id: string; visibility: string }[]).map(
        (i) => i.id,
      );
      expect(ids).not.toContain(pastorOnly);
      expect(ids).toContain(teamVisible);
      expect(
        (list.body.items as { visibility: string }[]).every(
          (i) => i.visibility === 'PRAYER_TEAM',
        ),
      ).toBe(true);
    });

    it('le pasteur lit tout ; un inconnu, un autre pasteur et le fidèle côté église reçoivent 403', async () => {
      await detail('pastor', pastorOnly).expect(200);
      await detail('outsider', teamVisible).expect(403);
      await detail('pastor2', teamVisible).expect(403);
      await api()
        .get(`/api/v1/organizations/${org.id}/prayer-requests`)
        .set(bearer(t('outsider')))
        .expect(403);
      await api()
        .post(`/api/v1/prayer-requests/${pastorOnly}/prayed`)
        .set(bearer(t('team')))
        .expect(403);
    });

    it("inscrit chaque lecture au journal d'audit", async () => {
      await detail('pastor', pastorOnly).expect(200);
      const logs = await prisma.auditLog.findMany({
        where: {
          action: 'prayer.read',
          entityType: 'prayer_request',
          entityId: pastorOnly,
          actorId: users.pastor.id,
        },
      });
      expect(logs.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(logs)).not.toContain(PLAIN);
      // Les aperçus de la liste sont journalisés eux aussi
      await api()
        .get(`/api/v1/organizations/${org.id}/prayer-requests`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(
        await prisma.auditLog.count({
          where: { action: 'prayer.preview', entityId: pastorOnly },
        }),
      ).toBeGreaterThan(0);
    });

    it('le Super Admin ne voit jamais le contenu, seulement des statistiques', async () => {
      await detail('pastor', pastorOnly).expect(200);
      await api()
        .get(`/api/v1/prayer-requests/${pastorOnly}`)
        .set(bearer(superAdmin))
        .expect(403);
      await api()
        .get(`/api/v1/organizations/${org.id}/prayer-requests`)
        .set(bearer(superAdmin))
        .expect(403);
      const stats = await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(superAdmin))
        .expect(200);
      expect(stats.body.requests.total).toBeGreaterThan(0);
      expect(JSON.stringify(stats.body)).not.toContain(PLAIN);
      await api()
        .get('/api/v1/admin/prayer/stats')
        .set(bearer(t('pastor')))
        .expect(403);
    });

    it("l'équipe de prière n'accède à rien d'autre (branche, équipe)", async () => {
      await api()
        .get(`/api/v1/branches/${org.branchId}`)
        .set(bearer(t('team')))
        .expect(403);
      await api()
        .get(`/api/v1/branches/${org.branchId}/members`)
        .set(bearer(t('team')))
        .expect(403);
      await api()
        .get(`/api/v1/organizations/${org.id}/prayer-wall`)
        .set(bearer(t('team')))
        .expect(403);
    });

    it('note interne chiffrée, jamais visible du fidèle ; « Confier à » ; signaler ; compteur', async () => {
      const noted = await api()
        .patch(`/api/v1/prayer-requests/${teamVisible}/note`)
        .set(bearer(t('pastor')))
        .send({ note: 'Appeler mardi, note-confidentielle' })
        .expect(200);
      expect(noted.body.note).toBe('Appeler mardi, note-confidentielle');
      const raw = await prisma.$queryRaw<{ row: string }[]>`
        SELECT row_to_json(p)::text AS row FROM prayer_requests p WHERE id = ${teamVisible}::uuid`;
      expect(raw[0].row).not.toContain('note-confidentielle');
      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${teamVisible}`)
        .set(bearer(t('jean')))
        .expect(200);
      expect(JSON.stringify(mine.body)).not.toContain('note-confidentielle');

      const team = await api()
        .get(`/api/v1/organizations/${org.id}/prayer-team`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(team.body.items.map((m: { id: string }) => m.id)).toContain(
        users.team.id,
      );
      const assigned = await api()
        .patch(`/api/v1/prayer-requests/${teamVisible}/assign`)
        .set(bearer(t('pastor')))
        .send({ userId: users.team.id })
        .expect(200);
      expect(assigned.body.assignedTo.id).toBe(users.team.id);
      // Une demande réservée au pasteur ne se confie pas à l'équipe de prière
      await api()
        .patch(`/api/v1/prayer-requests/${pastorOnly}/assign`)
        .set(bearer(t('pastor')))
        .send({ userId: users.team.id })
        .expect(400);
      await api()
        .patch(`/api/v1/prayer-requests/${teamVisible}/assign`)
        .set(bearer(t('team')))
        .send({ userId: users.team.id })
        .expect(403);

      const reported = await api()
        .post(`/api/v1/prayer-requests/${pastorOnly}/report`)
        .set(bearer(t('pastor')))
        .send({})
        .expect(200);
      expect(reported.body.reported).toBe(true);
      const summary = await api()
        .get(`/api/v1/organizations/${org.id}/prayer-requests/summary`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(summary.body).toEqual(
        expect.objectContaining({
          new: expect.any(Number),
          weekReceived: expect.any(Number),
          weekPrayed: expect.any(Number),
        }),
      );
    });
  });

  describe('Nous avons prié, exaucée, suppression, temps réel', () => {
    it('incrémente le compteur, notifie le fidèle sans contenu, puis ANSWERED et suppression', async () => {
      const created = await send('flood', { visibility: 'PRAYER_TEAM' }).expect(
        201,
      );
      const id = created.body.id as string;
      const believerSocket = await connect(t('flood'));
      const prayedEvent = waitEvent<Record<string, unknown>>(
        believerSocket,
        'prayer.request.prayed',
      );
      await detail('pastor', id).expect(200);
      const first = await api()
        .post(`/api/v1/prayer-requests/${id}/prayed`)
        .set(bearer(t('team')))
        .expect(200);
      expect(first.body).toMatchObject({ status: 'PRAYED', prayedCount: 1 });
      const second = await api()
        .post(`/api/v1/prayer-requests/${id}/prayed`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(second.body.prayedCount).toBe(2);
      const payload = await prayedEvent;
      expect(Object.keys(payload).sort()).toEqual([
        'organizationId',
        'organizationName',
        'requestId',
      ]);
      expect(JSON.stringify(payload)).not.toContain(PLAIN);

      const mine = await api()
        .get(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('flood')))
        .expect(200);
      expect(mine.body.prayedCount).toBe(2);
      expect(mine.body.lastPrayedAt).toBeTruthy();

      const answered = await api()
        .post(`/api/v1/me/prayer-requests/${id}/answered`)
        .set(bearer(t('flood')))
        .expect(200);
      expect(answered.body.status).toBe('ANSWERED');
      await api()
        .post(`/api/v1/prayer-requests/${id}/prayed`)
        .set(bearer(t('pastor')))
        .expect(400);

      await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('ruth')))
        .expect(404);
      await api()
        .delete(`/api/v1/me/prayer-requests/${id}`)
        .set(bearer(t('flood')))
        .expect(200);
      expect(await prisma.prayerRequest.count({ where: { id } })).toBe(0);
      await detail('pastor', id).expect(404);
    });

    it("notifie l'église d'une nouvelle demande sans contenu", async () => {
      const pastorSocket = await connect(t('pastor'));
      const teamSocket = await connect(t('team'));
      const received = waitEvent<Record<string, unknown>>(
        pastorSocket,
        'prayer.request.received',
      );
      let teamGot = false;
      teamSocket.on('prayer.request.received', () => (teamGot = true));
      await send('anne', { visibility: 'PASTOR_ONLY' }).expect(201);
      const payload = await received;
      expect(Object.keys(payload).sort()).toEqual([
        'organizationId',
        'organizationName',
        'requestId',
      ]);
      expect(JSON.stringify(payload)).not.toContain(PLAIN);
      await new Promise((r) => setTimeout(r, 200));
      // L'équipe de prière n'est pas prévenue d'une demande réservée au pasteur
      expect(teamGot).toBe(false);
    });
  });

  describe('Limite et détresse', () => {
    it('limite à 3 demandes par 24 h, comptées en base, même après suppression', async () => {
      await makeUser('limit', 'Lim');
      for (let i = 0; i < 3; i++) {
        const r = await send('limit', {}).expect(201);
        if (i === 0) {
          await api()
            .delete(`/api/v1/me/prayer-requests/${r.body.id}`)
            .set(bearer(t('limit')))
            .expect(200);
        }
      }
      const blocked = await send(
        'limit',
        {},
        { 'Accept-Language': 'en' },
      ).expect(429);
      expect(blocked.body.message).toMatch(/3 prayer requests today/);
      expect(
        await prisma.prayerQuotaEvent.count({
          where: { userId: users.limit.id },
        }),
      ).toBe(3);
    });

    it('signale la détresse et renvoie les numéros du pays seulement s’ils existent', async () => {
      await makeUser('distress', 'Dina');
      const country = await prisma.country.findFirstOrThrow({
        where: { iso2: 'CI' },
      });
      const before = country.helpLines;
      await prisma.user.update({
        where: { id: users.distress.id },
        data: { countryId: country.id },
      });
      try {
        await prisma.$executeRaw`UPDATE countries SET help_lines = NULL WHERE id = ${country.id}::uuid`;
        const empty = await send('distress', {
          text: 'Je veux mourir, je n’en peux plus',
        }).expect(201);
        expect(empty.body).toMatchObject({ distress: true, helpLines: [] });

        await prisma.country.update({
          where: { id: country.id },
          data: {
            helpLines: [
              { label: 'Ligne de test', labelEn: 'Test line', phone: '0000' },
            ],
          },
        });
        const fr = await send('distress', {
          text: 'Parfois je pense à me suicider',
        }).expect(201);
        expect(fr.body.helpLines).toEqual([
          { label: 'Ligne de test', phone: '0000' },
        ]);
        const en = await send(
          'distress',
          { text: 'I want to end my life' },
          { 'Accept-Language': 'en' },
        ).expect(201);
        expect(en.body.distress).toBe(true);
        expect(en.body.helpLines[0].label).toBe('Test line');
      } finally {
        if (before === null) {
          await prisma.$executeRaw`UPDATE countries SET help_lines = NULL WHERE id = ${country.id}::uuid`;
        } else {
          await prisma.country.update({
            where: { id: country.id },
            data: { helpLines: before },
          });
        }
      }
    });
  });

  describe('Conservation de 6 mois', () => {
    it('supprime les demandes terminées anciennes et garde les autres', async () => {
      await makeUser('old', 'Vieux');
      const mk = async (
        status: 'RECEIVED' | 'PRAYED' | 'ANSWERED' | 'CLOSED',
        months: number,
      ) => {
        const created = await prisma.prayerRequest.create({
          data: {
            userId: users.old.id,
            organizationId: org.id,
            textEnc: 'v1.x.y.z',
            status,
            lastActivityAt: new Date(Date.now() - months * 31 * 86400_000),
          },
        });
        return created.id;
      };
      const oldAnswered = await mk('ANSWERED', 7);
      const oldClosed = await mk('CLOSED', 7);
      const oldPrayed = await mk('PRAYED', 7);
      const oldReceived = await mk('RECEIVED', 7);
      const recentPrayed = await mk('PRAYED', 2);
      const removed = await app.get(PrayerRetentionService).cleanup();
      expect(removed).toBeGreaterThanOrEqual(3);
      const left = await prisma.prayerRequest.findMany({
        where: {
          id: {
            in: [oldAnswered, oldClosed, oldPrayed, oldReceived, recentPrayed],
          },
        },
        select: { id: true },
      });
      expect(left.map((l) => l.id).sort()).toEqual(
        [oldReceived, recentPrayed].sort(),
      );
    });
  });

  describe('Mur de prière', () => {
    let postId: string;
    // Lettres seulement : une suite de chiffres passerait pour un numéro de téléphone
    const PUBLIC = `Priez pour ma famille ${tag.replace(/\d/g, (d) => 'abcdefghij'[Number(d)])}`;
    const wall = (orgId?: string) =>
      api().get(
        `/api/v1/prayer-wall${orgId ? `?organizationId=${orgId}` : ''}`,
      );

    it('publie tout de suite avec l’accord du fidèle, la version publique seulement', async () => {
      await makeUser('wall1', 'Wanda');
      const created = await send('wall1', {
        shareOnWall: true,
        wallText: PUBLIC,
      }).expect(201);
      postId = created.body.wallPost.id as string;
      expect(created.body.wallPost.status).toBe('APPROVED');

      // Hors église ou rôle insuffisant : pas de modération
      await api()
        .patch(`/api/v1/prayer-wall/${postId}/moderation`)
        .set(bearer(t('team')))
        .send({ action: 'approve' })
        .expect(403);
      await api()
        .patch(`/api/v1/prayer-wall/${postId}/moderation`)
        .set(bearer(t('pastor2')))
        .send({ action: 'approve' })
        .expect(403);
      await api()
        .patch(`/api/v1/prayer-wall/${postId}/moderation`)
        .set(bearer(t('pastor')))
        .send({ action: 'reject' })
        .expect(400);

      const list = await wall(org.id).expect(200);
      const item = list.body.items.find((i: { id: string }) => i.id === postId);
      expect(item).toMatchObject({
        text: PUBLIC,
        displayName: 'Wanda',
        prayCount: 0,
      });
      const dump = JSON.stringify(list.body);
      expect(dump).not.toContain(PLAIN);
      expect(dump).not.toContain('Nomcomplet');
      expect(dump).not.toContain(users.wall1.phone);
      // Filtre par église et mur global
      expect(
        (await wall(otherOrg.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(false);
      expect(
        (await wall().expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(true);
    });

    it('résumé avec un numéro : en attente de l’église, publié après validation', async () => {
      await makeUser('wall5', 'Wilma');
      const created = await send('wall5', {
        shareOnWall: true,
        wallText: `Appelez-moi au 07 01 02 03 04 ${tag}`,
      }).expect(201);
      const pendingId = created.body.wallPost.id as string;
      expect(created.body.wallPost.status).toBe('PENDING');
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === pendingId,
        ),
      ).toBe(false);
      const pending = await api()
        .get(`/api/v1/organizations/${org.id}/prayer-wall`)
        .set(bearer(t('pastor')))
        .expect(200);
      expect(pending.body.items.map((i: { id: string }) => i.id)).toContain(
        pendingId,
      );
      await api()
        .patch(`/api/v1/prayer-wall/${pendingId}/moderation`)
        .set(bearer(t('pastor')))
        .send({ action: 'approve' })
        .expect(200);
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === pendingId,
        ),
      ).toBe(true);
    });

    it('« Je prie » : une fois par fidèle, prévient l’auteur ; invité refusé', async () => {
      const author = await connect(t('wall1'));
      const prayed = waitEvent<Record<string, unknown>>(
        author,
        'prayer.wall.prayed',
      );
      await api().post(`/api/v1/prayer-wall/${postId}/pray`).expect(401);
      const a = await api()
        .post(`/api/v1/prayer-wall/${postId}/pray`)
        .set(bearer(t('ruth')))
        .expect(200);
      expect(a.body).toEqual({ prayed: true, prayCount: 1 });
      const again = await api()
        .post(`/api/v1/prayer-wall/${postId}/pray`)
        .set(bearer(t('ruth')))
        .expect(200);
      expect(again.body.prayCount).toBe(1);
      expect(await prayed).toEqual({ postId, prayCount: 1 });
      await api()
        .post(`/api/v1/prayer-wall/${postId}/pray`)
        .set(bearer(t('wall1')))
        .expect(400);
      const asRuth = await api()
        .get(`/api/v1/prayer-wall?organizationId=${org.id}`)
        .set(bearer(t('ruth')))
        .expect(200);
      expect(
        asRuth.body.items.find((i: { id: string }) => i.id === postId),
      ).toMatchObject({ prayedByMe: true, prayCount: 1 });
    });

    it('masque après 3 signalements ; file Super Admin avec le texte public seulement', async () => {
      await api()
        .post(`/api/v1/prayer-wall/${postId}/report`)
        .set(bearer(t('ruth')))
        .send({})
        .expect(200);
      await api()
        .post(`/api/v1/prayer-wall/${postId}/report`)
        .set(bearer(t('ruth')))
        .send({})
        .expect(200); // même fidèle : un seul signalement compte
      await api()
        .post(`/api/v1/prayer-wall/${postId}/report`)
        .set(bearer(t('eli')))
        .send({ reason: 'Contenu inapproprié' })
        .expect(200);
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(true);
      await api()
        .post(`/api/v1/prayer-wall/${postId}/report`)
        .set(bearer(t('anne')))
        .send({})
        .expect(200);
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(false);

      const queue = await api()
        .get('/api/v1/admin/prayer-wall')
        .set(bearer(superAdmin))
        .expect(200);
      const entry = queue.body.items.find(
        (i: { id: string }) => i.id === postId,
      );
      expect(entry).toMatchObject({ text: PUBLIC });
      expect(entry.reports.count).toBe(3);
      expect(JSON.stringify(queue.body)).not.toContain(PLAIN);
      await api()
        .get('/api/v1/admin/prayer-wall')
        .set(bearer(t('pastor')))
        .expect(403);

      // Le Super Admin peut réafficher
      await api()
        .patch(`/api/v1/admin/prayer-wall/${postId}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: false })
        .expect(200);
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(true);
    });

    it('l’auteur retire sa publication ; un refus renvoie le motif à l’auteur', async () => {
      await api()
        .delete(`/api/v1/prayer-wall/${postId}`)
        .set(bearer(t('ruth')))
        .expect(404);
      await api()
        .delete(`/api/v1/prayer-wall/${postId}`)
        .set(bearer(t('wall1')))
        .expect(200);
      expect(
        (await wall(org.id).expect(200)).body.items.some(
          (i: { id: string }) => i.id === postId,
        ),
      ).toBe(false);

      await makeUser('wall2', 'Wendy');
      const c = await send('wall2', {
        shareOnWall: true,
        wallText: 'Texte refusé',
        wallAnonymous: true,
      }).expect(201);
      await api()
        .patch(`/api/v1/prayer-wall/${c.body.wallPost.id}/moderation`)
        .set(bearer(t('pastor')))
        .send({ action: 'reject', reason: 'Trop de détails personnels' })
        .expect(200);
      const mine = await api()
        .get('/api/v1/prayer-wall/mine')
        .set(bearer(t('wall2')))
        .expect(200);
      expect(mine.body.items[0]).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Trop de détails personnels',
        displayName: 'Anonyme',
      });
      // Texte trop long pour le mur sans version publique : refus
      await makeUser('wall3', 'Wil');
      await send('wall3', { shareOnWall: true, text: 'a'.repeat(400) }).expect(
        400,
      );
    });

    it('supprimer la demande retire sa publication', async () => {
      await makeUser('wall4', 'Wim');
      const c = await send('wall4', {
        shareOnWall: true,
        wallText: 'Pour ma santé',
      }).expect(201);
      await api()
        .delete(`/api/v1/me/prayer-requests/${c.body.id}`)
        .set(bearer(t('wall4')))
        .expect(200);
      expect(
        await prisma.prayerWallPost.count({
          where: { id: c.body.wallPost.id },
        }),
      ).toBe(0);
    });
  });
});

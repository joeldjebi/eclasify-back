import { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

/**
 * Console Super Admin : tableau de bord, utilisateurs (suspension, sessions, accès Super Admin),
 * prédications (masquage plateforme), mise en avant (/catalog/featured), journal d'activité,
 * justificatifs de vérification des ministères.
 * La base de test garde ses données : tout est isolé par un suffixe unique.
 */
describe('Console Super Admin (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = async (token: string) =>
    (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
      .id as string;

  const tag = `SA${Date.now()}`;
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-sa-'));
  const pdf = join(dir, 'statuts.pdf');
  const fakePdf = join(dir, 'faux.pdf');

  let superAdmin: string;
  let superAdminId: string;
  let pastor: string;
  let pastorId: string;
  let outsider: string;
  let org: { id: string; branchId: string };
  let teachingId: string;

  beforeAll(async () => {
    writeFileSync(pdf, '%PDF-1.4\n% Statuts de test\n%%EOF\n');
    writeFileSync(fakePdf, 'ceci n’est pas un PDF');
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    superAdminId = await me(superAdmin);
    pastor = await loginWithOtp(app, randomCiPhone());
    pastorId = await me(pastor);
    outsider = await loginWithOtp(app, randomCiPhone());
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(pastor))
      .send({ firstName: 'Paul', lastName: `Yao${tag}` })
      .expect(200);

    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère`, city: 'Abidjan' })
      .expect(201);
    org = { id: created.body.id, branchId: created.body.mainBranchId };
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Enseignement publié avec un audio prêt (20 min). */
  const createTeaching = async (title: string) => {
    const media = await prisma.mediaFile.create({
      data: {
        organizationId: org.id,
        kind: 'AUDIO',
        originalPath: `test/${tag}/${title}.mp3`,
        streamPath: `test/${tag}/${title}.m4a`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 1200,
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
      },
    });
    return t.id;
  };

  describe('Permissions', () => {
    it('refuse les routes Super Admin à un autre compte (403) et sans connexion (401)', async () => {
      const routes: [string, string][] = [
        ['get', '/api/v1/admin/stats'],
        ['get', '/api/v1/admin/stats/pending'],
        ['get', '/api/v1/admin/users'],
        ['get', `/api/v1/admin/users/${pastorId}`],
        ['patch', `/api/v1/admin/users/${pastorId}/status`],
        ['post', `/api/v1/admin/users/${pastorId}/logout-all`],
        ['patch', `/api/v1/admin/users/${pastorId}/super-admin`],
        ['get', '/api/v1/admin/teachings'],
        ['get', '/api/v1/admin/featured'],
        ['put', '/api/v1/admin/featured'],
        ['get', '/api/v1/admin/collections'],
        ['post', '/api/v1/admin/collections'],
        ['get', '/api/v1/admin/audit-logs'],
        ['get', `/api/v1/admin/organizations/${org.id}/documents`],
      ];
      for (const [method, path] of routes) {
        await api()
          [method as 'get'](path)
          .set(bearer(pastor))
          .send({})
          .expect(403);
        await api()[method as 'get'](path).send({}).expect(401);
      }
    });
  });

  describe('Justificatifs de vérification', () => {
    let docId: string;

    it("l'administrateur du ministère envoie une pièce ; les autres comptes n'y ont pas accès", async () => {
      await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(outsider))
        .field('type', 'STATUTS')
        .attach('file', pdf, { contentType: 'application/pdf' })
        .expect(403);
      await api()
        .get(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(outsider))
        .expect(403);
      // Type inconnu, faux PDF, format refusé
      await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'PASSEPORT')
        .attach('file', pdf, { contentType: 'application/pdf' })
        .expect(400);
      await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'STATUTS')
        .attach('file', fakePdf, { contentType: 'application/pdf' })
        .expect(400);
      await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'STATUTS')
        .attach('file', pdf, { contentType: 'text/plain' })
        .expect(400);

      const res = await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'STATUTS')
        .attach('file', pdf, { contentType: 'application/pdf' })
        .expect(201);
      docId = res.body.id;
      expect(res.body).toMatchObject({
        type: 'STATUTS',
        status: 'PENDING',
        mimeType: 'application/pdf',
      });
      expect(res.body.url).toContain('/api/v1/files/');
      expect(res.body.file).toBeUndefined();

      const list = await api()
        .get(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .expect(200);
      expect(list.body.verificationStatus).toBe('PENDING');
      expect(list.body.documents).toHaveLength(1);
      expect(list.body.checklist).toEqual([
        { type: 'STATUTS', status: 'PENDING' },
        { type: 'RECEPISSE', status: 'MISSING' },
        { type: 'PIECE_IDENTITE_RESPONSABLE', status: 'MISSING' },
      ]);
      expect(list.body.complete).toBe(false);

      // Le lien temporaire sert bien le fichier
      const url = new URL(res.body.url as string);
      const file = await api()
        .get(url.pathname + url.search)
        .buffer(true)
        .expect(200);
      expect(file.body.toString().startsWith('%PDF')).toBe(true);
    });

    it('le Super Admin voit les pièces, accepte ou refuse avec un motif', async () => {
      const list = await api()
        .get(`/api/v1/admin/organizations/${org.id}/documents`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.documents[0].id).toBe(docId);
      expect(list.body.documents[0].url).toContain('/api/v1/files/');

      const pending = await api()
        .get('/api/v1/admin/stats/pending')
        .set(bearer(superAdmin))
        .expect(200);
      expect(pending.body.documents).toBeGreaterThanOrEqual(1);
      expect(pending.body.organizations).toBeGreaterThanOrEqual(1);

      // Refus sans motif : refusé
      await api()
        .patch(`/api/v1/admin/organizations/${org.id}/documents/${docId}`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED' })
        .expect(400);
      const rejected = await api()
        .patch(`/api/v1/admin/organizations/${org.id}/documents/${docId}`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED', note: 'Document illisible' })
        .expect(200);
      expect(rejected.body).toMatchObject({
        status: 'REJECTED',
        note: 'Document illisible',
      });
      expect(rejected.body.reviewedAt).toBeTruthy();

      const orgSide = await api()
        .get(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .expect(200);
      expect(orgSide.body.documents[0]).toMatchObject({
        status: 'REJECTED',
        note: 'Document illisible',
      });

      // Une pièce d'un autre ministère : introuvable
      await api()
        .patch(
          `/api/v1/admin/organizations/00000000-0000-4000-8000-000000000000/documents/${docId}`,
        )
        .set(bearer(superAdmin))
        .send({ status: 'ACCEPTED' })
        .expect(404);
    });

    it('supprime une pièce refusée ; une pièce acceptée ou un ministère vérifié ne se supprime plus', async () => {
      await api()
        .delete(`/api/v1/organizations/${org.id}/documents/${docId}`)
        .set(bearer(outsider))
        .expect(403);
      await api()
        .delete(`/api/v1/organizations/${org.id}/documents/${docId}`)
        .set(bearer(pastor))
        .expect(204);

      const again = await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'RECEPISSE')
        .attach('file', pdf, { contentType: 'application/pdf' })
        .expect(201);
      await api()
        .patch(
          `/api/v1/admin/organizations/${org.id}/documents/${again.body.id}`,
        )
        .set(bearer(superAdmin))
        .send({ status: 'ACCEPTED' })
        .expect(200);
      await api()
        .delete(`/api/v1/organizations/${org.id}/documents/${again.body.id}`)
        .set(bearer(pastor))
        .expect(409);

      const other = await api()
        .post(`/api/v1/organizations/${org.id}/documents`)
        .set(bearer(pastor))
        .field('type', 'AUTRE')
        .attach('file', pdf, { contentType: 'application/pdf' })
        .expect(201);
      await api()
        .patch(`/api/v1/admin/organizations/${org.id}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      await api()
        .delete(`/api/v1/organizations/${org.id}/documents/${other.body.id}`)
        .set(bearer(pastor))
        .expect(409);
    });
  });

  describe('Prédications : masquage plateforme et mise en avant', () => {
    let shareCode: string;
    let collectionId: string;

    beforeAll(async () => {
      teachingId = await createTeaching('Visible');
      // Une écoute qualifiée : l'enseignement apparaît dans les classements
      await api()
        .post(`/api/v1/catalog/teachings/${teachingId}/listens/qualify`)
        .send({ positionSec: 400, deviceId: `dev-${tag}` })
        .expect(200);
      const share = await api()
        .post(`/api/v1/catalog/teachings/${teachingId}/shares`)
        .set(bearer(outsider))
        .send({ channel: 'WHATSAPP' })
        .expect(201);
      shareCode = share.body.code;
    });

    const inCatalog = async () => {
      const list = await api()
        .get('/api/v1/catalog/teachings')
        .query({ organizationId: org.id })
        .expect(200);
      return (list.body.items as { id: string }[]).some(
        (t) => t.id === teachingId,
      );
    };
    const inRankings = async () => {
      const r = await api()
        .get('/api/v1/catalog/rankings')
        .query({ organizationId: org.id, type: 'trending' })
        .expect(200);
      return (r.body.items as { id: string }[]).some(
        (t) => t.id === teachingId,
      );
    };

    it('liste toutes les prédications avec filtres', async () => {
      const draft = await createTeaching('Brouillon');
      await prisma.teaching.update({
        where: { id: draft },
        data: { status: 'DRAFT', publishedAt: null },
      });
      const all = await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id })
        .expect(200);
      expect(all.body.total).toBe(2);
      const drafts = await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, status: 'DRAFT' })
        .expect(200);
      expect(drafts.body.items.map((t: { id: string }) => t.id)).toEqual([
        draft,
      ]);
      expect(drafts.body.items[0].isPubliclyVisible).toBe(false);
      expect(drafts.body.items[0].notVisibleReasons).toContain('NOT_PUBLISHED');
      const search = await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ search: `${tag} visible`, kind: 'AUDIO' })
        .expect(200);
      expect(search.body.items.map((t: { id: string }) => t.id)).toEqual([
        teachingId,
      ]);
      expect(search.body.items[0].isPubliclyVisible).toBe(true);
      await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ status: 'NOPE' })
        .expect(400);

      const detail = await api()
        .get(`/api/v1/admin/teachings/${teachingId}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.counts.qualifiedListens).toBe(1);
      expect(detail.body.streamUrl).toContain('/api/v1/files/');
    });

    it('« À la une » et sélections : servis par /catalog/featured', async () => {
      const before = await api().get('/api/v1/catalog/featured').expect(200);
      expect(before.body).toHaveProperty('hero');
      expect(Array.isArray(before.body.collections)).toBe(true);

      await api()
        .put('/api/v1/admin/featured')
        .set(bearer(superAdmin))
        .send({ teachingIds: ['00000000-0000-4000-8000-000000000000'] })
        .expect(400);
      const hero = await api()
        .put('/api/v1/admin/featured')
        .set(bearer(superAdmin))
        .send({ teachingIds: [teachingId] })
        .expect(200);
      expect(hero.body.heroes[0].id).toBe(teachingId);

      const collection = await api()
        .post('/api/v1/admin/collections')
        .set(bearer(superAdmin))
        .send({
          title: `${tag} Spécial Noël`,
          description: 'Pour préparer Noël',
          teachingIds: [teachingId],
        })
        .expect(201);
      collectionId = collection.body.id;
      expect(collection.body.slug).toMatch(/-special-noel$/);
      expect(collection.body.isLive).toBe(true);

      // Dates incohérentes
      await api()
        .patch(`/api/v1/admin/collections/${collectionId}`)
        .set(bearer(superAdmin))
        .send({ activeFrom: '2030-01-02', activeTo: '2030-01-01' })
        .expect(400);

      const featured = await api().get('/api/v1/catalog/featured').expect(200);
      expect(featured.body.hero.id).toBe(teachingId);
      expect(featured.body.hero.title).toBe(`${tag} Visible`);
      const mine = (
        featured.body.collections as {
          id: string;
          title: string;
          items: { id: string }[];
        }[]
      ).find((c) => c.id === collectionId);
      expect(mine?.items.map((i) => i.id)).toEqual([teachingId]);

      // Sélection programmée plus tard : pas encore affichée
      await api()
        .patch(`/api/v1/admin/collections/${collectionId}`)
        .set(bearer(superAdmin))
        .send({ activeFrom: '2099-01-01T00:00:00.000Z' })
        .expect(200);
      const later = await api().get('/api/v1/catalog/featured').expect(200);
      expect(
        (later.body.collections as { id: string }[]).some(
          (c) => c.id === collectionId,
        ),
      ).toBe(false);
      await api()
        .patch(`/api/v1/admin/collections/${collectionId}`)
        .set(bearer(superAdmin))
        .send({ activeFrom: null })
        .expect(200);

      const featuredFilter = await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, featured: 'true' })
        .expect(200);
      expect(
        featuredFilter.body.items.map((t: { id: string }) => t.id),
      ).toEqual([teachingId]);
    });

    it("masquer retire l'enseignement du catalogue, des classements, des partages et de la mise en avant", async () => {
      expect(await inCatalog()).toBe(true);
      expect(await inRankings()).toBe(true);
      await api().get(`/api/v1/share/${shareCode}`).expect(200);

      await api()
        .patch(`/api/v1/admin/teachings/${teachingId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'hide' })
        .expect(400); // motif obligatoire
      const hidden = await api()
        .patch(`/api/v1/admin/teachings/${teachingId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'hide', reason: 'Contenu signalé' })
        .expect(200);
      expect(hidden.body).toMatchObject({
        hiddenByAdmin: true,
        adminHiddenReason: 'Contenu signalé',
        isPubliclyVisible: false,
      });

      expect(await inCatalog()).toBe(false);
      expect(await inRankings()).toBe(false);
      await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(404);
      await api().get(`/api/v1/share/${shareCode}`).expect(404);
      const featured = await api().get('/api/v1/catalog/featured').expect(200);
      expect(featured.body.hero?.id).not.toBe(teachingId);
      expect(
        (featured.body.collections as { id: string }[]).some(
          (c) => c.id === collectionId,
        ),
      ).toBe(false);

      const hiddenList = await api()
        .get('/api/v1/admin/teachings')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, hidden: 'true' })
        .expect(200);
      expect(hiddenList.body.items.map((t: { id: string }) => t.id)).toEqual([
        teachingId,
      ]);

      await api()
        .patch(`/api/v1/admin/teachings/${teachingId}/moderation`)
        .set(bearer(superAdmin))
        .send({ action: 'unhide' })
        .expect(200);
      expect(await inCatalog()).toBe(true);
      expect(await inRankings()).toBe(true);
    });

    it('supprime une sélection et vide « À la une »', async () => {
      await api()
        .delete(`/api/v1/admin/collections/${collectionId}`)
        .set(bearer(superAdmin))
        .expect(204);
      await api()
        .get(`/api/v1/admin/collections/${collectionId}`)
        .set(bearer(superAdmin))
        .expect(404);
      const cleared = await api()
        .put('/api/v1/admin/featured')
        .set(bearer(superAdmin))
        .send({ teachingIds: [] })
        .expect(200);
      expect(cleared.body.heroes).toEqual([]);
      const featured = await api().get('/api/v1/catalog/featured').expect(200);
      expect(featured.body.hero).toBeNull();
    });
  });

  describe('Utilisateurs', () => {
    const email = `fidele-${tag.toLowerCase()}@test.local`;
    const password = 'motdepasse-solide';
    let userId: string;
    let userRefresh: string;

    const login = () =>
      api().post('/api/v1/auth/login').send({ email, password });

    beforeAll(async () => {
      const reg = await api()
        .post('/api/v1/auth/register')
        .send({ email, password, firstName: 'Awa', lastName: `Koné${tag}` })
        .expect(201);
      userRefresh = reg.body.refreshToken;
      // Adresse vérifiée : le compte pourra devenir Super Admin
      await markVerifiedByToken(app, reg.body.accessToken as string);
      userId = await me(reg.body.accessToken as string);
    });

    it('recherche et filtre les comptes sans exposer de secret', async () => {
      const res = await api()
        .get('/api/v1/admin/users')
        .set(bearer(superAdmin))
        .query({ search: `Koné${tag}` })
        .expect(200);
      expect(res.body.total).toBe(1);
      const row = res.body.items[0];
      expect(row).toMatchObject({
        id: userId,
        email,
        accountStatus: 'ACTIVE',
        roles: ['BELIEVER'],
      });
      expect(row.passwordHash).toBeUndefined();

      const preachers = await api()
        .get('/api/v1/admin/users')
        .set(bearer(superAdmin))
        .query({ search: `Yao${tag}`, role: 'PREACHER' })
        .expect(200);
      expect(preachers.body.items[0].id).toBe(pastorId);
      expect(preachers.body.items[0].roles).toEqual(
        expect.arrayContaining(['PREACHER', 'ORG_STAFF']),
      );
      const none = await api()
        .get('/api/v1/admin/users')
        .set(bearer(superAdmin))
        .query({ search: `Yao${tag}`, role: 'BELIEVER' })
        .expect(200);
      expect(none.body.total).toBe(0);
      await api()
        .get('/api/v1/admin/users')
        .set(bearer(superAdmin))
        .query({ role: 'PASTEUR' })
        .expect(400);

      const detail = await api()
        .get(`/api/v1/admin/users/${pastorId}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.passwordHash).toBeUndefined();
      expect(detail.body.branchRoles[0]).toMatchObject({
        role: 'ORG_ADMIN',
        organization: { id: org.id },
      });
      expect(detail.body.counts.activeSessions).toBeGreaterThanOrEqual(1);
      expect(detail.body.lastActivityAt).toBeTruthy();
    });

    it('la suspension bloque la connexion, le renouvellement et les requêtes ; la réactivation les rétablit', async () => {
      const session = (await login().expect(200)).body as {
        accessToken: string;
      };
      await api()
        .patch(`/api/v1/admin/users/${userId}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED' })
        .expect(400); // motif obligatoire
      const suspended = await api()
        .patch(`/api/v1/admin/users/${userId}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', reason: 'Messages abusifs' })
        .expect(200);
      expect(suspended.body.accountStatus).toBe('SUSPENDED');
      expect(suspended.body.suspension.reason).toBe('Messages abusifs');
      expect(suspended.body.counts.activeSessions).toBe(0);

      await login().expect(403);
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: userRefresh })
        .expect(401);
      await api()
        .get('/api/v1/auth/me')
        .set(bearer(session.accessToken))
        .expect(401);

      const list = await api()
        .get('/api/v1/admin/users')
        .set(bearer(superAdmin))
        .query({ search: `Koné${tag}`, status: 'SUSPENDED' })
        .expect(200);
      expect(list.body.total).toBe(1);

      await api()
        .patch(`/api/v1/admin/users/${userId}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'ACTIVE' })
        .expect(200);
      await login().expect(200);
    });

    it('déconnecte un compte de tous ses appareils', async () => {
      const { refreshToken } = (await login().expect(200)).body as {
        refreshToken: string;
      };
      const res = await api()
        .post(`/api/v1/admin/users/${userId}/logout-all`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(res.body.closedSessions).toBeGreaterThanOrEqual(1);
      await api()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken })
        .expect(401);
    });

    it('donne et retire l’accès Super Admin, avec garde-fous', async () => {
      // Pas de mot de passe : ne pourrait pas se connecter à la console
      await api()
        .patch(`/api/v1/admin/users/${pastorId}/super-admin`)
        .set(bearer(superAdmin))
        .send({ value: true })
        .expect(400);
      // Jamais soi-même
      await api()
        .patch(`/api/v1/admin/users/${superAdminId}/super-admin`)
        .set(bearer(superAdmin))
        .send({ value: false })
        .expect(400);
      await api()
        .patch(`/api/v1/admin/users/${superAdminId}/status`)
        .set(bearer(superAdmin))
        .send({ status: 'SUSPENDED', reason: 'Test' })
        .expect(400);

      const granted = await api()
        .patch(`/api/v1/admin/users/${userId}/super-admin`)
        .set(bearer(superAdmin))
        .send({ value: true })
        .expect(200);
      expect(granted.body.isSuperAdmin).toBe(true);
      expect(granted.body.roles).toContain('SUPER_ADMIN');
      const token = (await login().expect(200)).body.accessToken as string;
      await api().get('/api/v1/admin/stats').set(bearer(token)).expect(200);

      const revoked = await api()
        .patch(`/api/v1/admin/users/${userId}/super-admin`)
        .set(bearer(superAdmin))
        .send({ value: false })
        .expect(200);
      expect(revoked.body.isSuperAdmin).toBe(false);
      await api().get('/api/v1/admin/stats').set(bearer(token)).expect(403);
    });
  });

  describe('Tableau de bord', () => {
    it('renvoie les chiffres, l’évolution par jour et les éléments en attente', async () => {
      await api()
        .get('/api/v1/admin/stats')
        .set(bearer(superAdmin))
        .query({ days: 15 })
        .expect(400);
      const res = await api()
        .get('/api/v1/admin/stats')
        .set(bearer(superAdmin))
        .query({ days: 7 })
        .expect(200);
      expect(res.body.days).toBe(7);
      expect(res.body.series).toHaveLength(7);
      expect(res.body.series[6].day).toBe(
        new Date().toISOString().slice(0, 10),
      );
      expect(res.body.series[6].newUsers).toBeGreaterThanOrEqual(3);
      expect(res.body.totals.users).toBeGreaterThanOrEqual(3);
      expect(res.body.totals.organizations.total).toBeGreaterThanOrEqual(1);
      expect(res.body.totals.teachings.audio).toBeGreaterThanOrEqual(1);
      expect(typeof res.body.totals.listeningHours).toBe('number');
      expect(res.body.period.qualifiedListens).toBeGreaterThanOrEqual(1);
      expect(
        (res.body.topTeachings as { id: string }[]).length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        (res.body.byCountry as { iso2: string }[]).some((c) => c.iso2 === 'CI'),
      ).toBe(true);
      expect(res.body.pending).toHaveProperty('reportedComments');
      expect(res.body.pending).toHaveProperty('failedMedia');
    });
  });

  describe("Journal d'activité", () => {
    it('filtre par action, élément, ministère, auteur et dates', async () => {
      const byOrg = await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, limit: 100 })
        .expect(200);
      const actions = (byOrg.body.items as { action: string }[]).map(
        (a) => a.action,
      );
      expect(actions).toEqual(
        expect.arrayContaining([
          'organization.create',
          'organization.verification',
          'organization_document.upload',
          'organization_document.review',
          'teaching.admin_hide',
        ]),
      );

      const hides = await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ action: 'teaching.admin_hide', entityId: teachingId })
        .expect(200);
      expect(hides.body.total).toBe(1);
      expect(hides.body.items[0]).toMatchObject({
        entityType: 'teaching',
        entityLabel: `${tag} Visible`,
        organization: { id: org.id },
        actor: { id: superAdminId },
      });
      expect(hides.body.items[0].data.reason).toBe('Contenu signalé');

      const byActor = await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ actor: pastorId, entityType: 'organization_document' })
        .expect(200);
      expect(byActor.body.total).toBe(4);

      const future = await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, from: '2099-01-01' })
        .expect(200);
      expect(future.body.total).toBe(0);
      const today = new Date().toISOString().slice(0, 10);
      const untilToday = await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ organizationId: org.id, from: today, to: today })
        .expect(200);
      expect(untilToday.body.total).toBe(byOrg.body.total);

      await api()
        .get('/api/v1/admin/audit-logs')
        .set(bearer(superAdmin))
        .query({ action: 'DROP TABLE' })
        .expect(400);
    });
  });
});

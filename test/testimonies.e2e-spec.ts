import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  publishedTestimony,
  TestimoniesService,
} from '../src/testimonies/testimonies.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

type TestimonyPublic = {
  id: string;
  text: string;
  reasons: string[];
  author: { displayName: string };
  createdAt: string;
  teaching: {
    id: string;
    title: string;
    helpedCount: number;
    branch: { organization: { id: string } };
  };
};

type ModerationItem = {
  id: string;
  text: string;
  status: string;
  rejectionReason: string | null;
  author: { displayName: string; name: string };
  hidden: { isHidden: boolean; byAdmin: boolean; reason: string | null };
  reports: { count: number };
  teaching: { id: string; title: string };
};

/**
 * « Ce message m'a aidé » et témoignages : réaction unique par personne, équipe exclue,
 * relecture par l'église, signalements, vitrine (2 par église au plus), besoins, Super Admin.
 * Base persistante : ministères au nom unique pour chaque exécution.
 */
describe("Ce message m'a aidé et témoignages (e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = async (token: string) =>
    (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
      .id as string;

  const tag = `Tem${Date.now()}`;
  let superAdmin: string;
  let pastorA: string;
  let pastorAId: string;
  let pastorB: string;
  let pastorBId: string;
  let orgA: { id: string; branchId: string };
  let orgB: { id: string; branchId: string };
  let t1: string;
  let t2: string;
  const bTeachings: string[] = [];
  const users: Record<string, { id: string; token: string }> = {};
  const tok = (key: string) => users[key].token;

  const believer = async (key: string, firstName: string | null) => {
    const u = await prisma.user.create({
      data: {
        phone: `+225${randomCiPhone()}`,
        firstName,
        lastName: firstName ? 'Testeur' : null,
      },
    });
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken };
  };

  const createOrg = async (token: string, name: string) => {
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(token))
      .send({ country: 'CI', name })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const detail = await api()
      .get(`/api/v1/organizations/${org.body.id}`)
      .set(bearer(token))
      .expect(200);
    return {
      id: org.body.id as string,
      branchId: detail.body.mainBranchId as string,
    };
  };

  const createTeaching = async (
    org: { id: string; branchId: string },
    preacherId: string,
    title: string,
  ) => {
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
        preacherId,
        createdById: preacherId,
        title: `${tag} ${title}`,
        bibleReferences: [],
        mediaId: media.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
      },
    });
    return t.id;
  };

  const react = (
    token: string,
    teachingId: string,
    body: Record<string, unknown>,
  ) =>
    api()
      .post(`/api/v1/teachings/${teachingId}/impact`)
      .set(bearer(token))
      .send(body);

  const impact = async (teachingId: string, token?: string) => {
    const req = api().get(`/api/v1/teachings/${teachingId}/impact`);
    if (token) req.set(bearer(token));
    return (await req.expect(200)).body as {
      helpedCount: number;
      reasons: Record<string, number>;
      mine: {
        reasons: string[];
        testimony: {
          id: string;
          text: string;
          status: string;
          anonymous: boolean;
          rejectionReason?: string | null;
        } | null;
      } | null;
    };
  };

  const published = async (teachingId: string) =>
    (await api().get(`/api/v1/teachings/${teachingId}/testimonies`).expect(200))
      .body as { items: TestimonyPublic[]; nextCursor: string | null };

  const moderate = (
    token: string,
    id: string,
    action: 'approve' | 'reject',
    reason?: string,
  ) =>
    api()
      .patch(`/api/v1/testimonies/${id}/moderation`)
      .set(bearer(token))
      .send({ action, reason });

  const TEXT =
    "Ce message m'a rappelé que Dieu reste fidèle, même dans l'épreuve.";

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    pastorA = await loginWithOtp(app, randomCiPhone());
    pastorB = await loginWithOtp(app, randomCiPhone());
    pastorAId = await me(pastorA);
    pastorBId = await me(pastorB);
    orgA = await createOrg(pastorA, `${tag} Ministère A`);
    orgB = await createOrg(pastorB, `${tag} Ministère B`);
    t1 = await createTeaching(orgA, pastorAId, 'T1');
    t2 = await createTeaching(orgA, pastorAId, 'T2');
    for (const n of [1, 2, 3]) {
      bTeachings.push(await createTeaching(orgB, pastorBId, `B${n}`));
    }
    for (const [key, first] of [
      ['u1', 'Awa Marie'],
      ['u2', 'Marc'],
      ['u3', 'Ruth'],
      ['u4', 'Eli'],
      ['u5', 'Anne'],
      ['u6', 'Jean'],
      ['u7', null],
      ['staff', 'Sara'],
      ['treasurer', 'Tom'],
      ['flood', 'Flo'],
    ] as const) {
      await believer(key, first);
    }
    await prisma.branchRole.createMany({
      data: [
        { userId: users.staff.id, branchId: orgA.branchId, role: 'PREACHER' },
        {
          userId: users.treasurer.id,
          branchId: orgA.branchId,
          role: 'TREASURER',
        },
      ],
    });
    // Ces fidèles ont écouté tous les messages en entier : le droit de témoigner (80 %) est
    // couvert à part, dans testimonies-v2.e2e-spec.ts
    for (const teachingId of [t1, t2, ...bTeachings]) {
      await prisma.playbackProgress.createMany({
        data: Object.values(users).map((u) => ({
          userId: u.id,
          teachingId,
          positionSec: 600,
          durationSec: 600,
          completed: true,
          listenedSec: 600,
          updatedAt: new Date(),
        })),
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe("Réaction « m'a aidé »", () => {
    it('enregistre une réaction sans témoignage', async () => {
      const res = await react(tok('u1'), t1, {
        reasons: ['CONSOLED'],
      }).expect(200);
      expect(res.body).toEqual({
        helped: true,
        helpedCount: 1,
        testimony: null,
      });
    });

    it('met à jour la réaction sans doublon', async () => {
      const res = await react(tok('u1'), t1, {
        reasons: ['STRENGTHENED', 'CONSOLED', 'CONSOLED'],
      }).expect(200);
      expect(res.body.helpedCount).toBe(1);
      const state = await impact(t1, tok('u1'));
      expect(state.mine?.reasons).toEqual(['CONSOLED', 'STRENGTHENED']);
      expect(state.reasons).toMatchObject({
        CONSOLED: 1,
        STRENGTHENED: 1,
        FREED: 0,
        MOVED_FORWARD: 0,
        ANSWERED: 0,
      });
      expect(
        await prisma.teachingImpact.count({ where: { teachingId: t1 } }),
      ).toBe(1);
    });

    it('refuse 0 ou plus de 3 raisons et une raison inconnue', async () => {
      await react(tok('u2'), t1, { reasons: [] }).expect(400);
      await react(tok('u2'), t1, {
        reasons: ['CONSOLED', 'FREED', 'ANSWERED', 'STRENGTHENED'],
      }).expect(400);
      await react(tok('u2'), t1, { reasons: ['HAPPY'] }).expect(400);
      await api()
        .post(`/api/v1/teachings/${t1}/impact`)
        .send({ reasons: ['CONSOLED'] })
        .expect(401);
    });

    it('retire une réaction', async () => {
      const added = await react(tok('u2'), t1, {
        reasons: ['FREED'],
      }).expect(200);
      expect(added.body.helpedCount).toBe(2);
      const removed = await api()
        .delete(`/api/v1/teachings/${t1}/impact`)
        .set(bearer(tok('u2')))
        .expect(200);
      expect(removed.body).toEqual({ helped: false, helpedCount: 1 });
      expect((await impact(t1, tok('u2'))).mine).toBeNull();
    });

    it("l'équipe de l'église ne compte pas et ne peut pas témoigner", async () => {
      const res = await react(tok('staff'), t1, {
        reasons: ['MOVED_FORWARD'],
      }).expect(200);
      expect(res.body.helpedCount).toBe(1);
      expect((await impact(t1)).reasons.MOVED_FORWARD).toBe(0);
      const refused = await react(tok('staff'), t1, {
        reasons: ['MOVED_FORWARD'],
        testimony: TEXT,
      }).expect(403);
      expect(refused.body.message).toContain("l'équipe de cette église");
      await react(pastorA, t1, {
        reasons: ['CONSOLED'],
        testimony: TEXT,
      }).expect(403);
    });

    it('le catalogue expose helpedCount (liste et détail)', async () => {
      const detail = await api()
        .get(`/api/v1/catalog/teachings/${t1}`)
        .expect(200);
      expect(detail.body.helpedCount).toBe(1);
      const list = await api()
        .get('/api/v1/catalog/teachings')
        .query({ organizationId: orgA.id })
        .expect(200);
      const items = list.body.items as { id: string; helpedCount: number }[];
      expect(items.find((t) => t.id === t1)?.helpedCount).toBe(1);
      expect(items.find((t) => t.id === t2)?.helpedCount).toBe(0);
    });

    it('lecture publique sans connexion : mine = null', async () => {
      const state = await impact(t1);
      expect(state.helpedCount).toBe(1);
      expect(state.mine).toBeNull();
    });
  });

  describe('Témoignages et relecture par l’église', () => {
    let tst1: string;

    it('témoignage → PENDING, texte nettoyé, invisible tant qu’il n’est pas validé', async () => {
      await react(tok('u1'), t1, {
        reasons: ['CONSOLED'],
        testimony: 'Trop court',
      }).expect(400);
      const res = await react(tok('u1'), t1, {
        reasons: ['CONSOLED'],
        testimony: `  <b>${TEXT}</b>  `,
      }).expect(200);
      expect(res.body.helpedCount).toBe(1);
      expect(res.body.testimony.status).toBe('PENDING');
      tst1 = res.body.testimony.id as string;
      const state = await impact(t1, tok('u1'));
      expect(state.mine?.testimony).toMatchObject({
        id: tst1,
        text: TEXT,
        status: 'PENDING',
        anonymous: false,
      });
      expect((await published(t1)).items).toHaveLength(0);
    });

    it('badge : témoignages en attente ; trésorier sans droit de relecture', async () => {
      const count = await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies/pending-count`)
        .set(bearer(pastorA))
        .expect(200);
      expect(count.body).toEqual({ pending: 1 });
      const list = await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies`)
        .set(bearer(tok('staff')))
        .expect(200);
      expect(list.body.counts).toEqual({
        PENDING: 1,
        APPROVED: 0,
        REJECTED: 0,
      });
      const item = list.body.items[0] as ModerationItem;
      expect(item).toMatchObject({
        id: tst1,
        status: 'PENDING',
        author: { displayName: 'Awa', name: 'Awa Marie Testeur' },
        teaching: { id: t1 },
      });
      await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies`)
        .set(bearer(tok('treasurer')))
        .expect(403);
      const none = await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies/pending-count`)
        .set(bearer(tok('treasurer')))
        .expect(200);
      expect(none.body).toEqual({ pending: 0 });
      // Autre église : pas de droit
      await moderate(pastorB, tst1, 'approve').expect(403);
    });

    it('approve → visible pour la prédication (prénom seul)', async () => {
      const res = await moderate(pastorA, tst1, 'approve').expect(200);
      expect(res.body.status).toBe('APPROVED');
      const page = await published(t1);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        id: tst1,
        text: TEXT,
        reasons: ['CONSOLED'],
        author: { displayName: 'Awa' },
        teaching: { id: t1, helpedCount: 1 },
      });
      expect(page.nextCursor).toBeNull();
      const audit = await prisma.auditLog.count({
        where: { entityId: tst1, action: 'testimony.approve' },
      });
      expect(audit).toBe(1);
    });

    it('modifier le texte repasse en PENDING ; l’anonymat seul ne change rien', async () => {
      const same = await react(tok('u1'), t1, {
        reasons: ['CONSOLED'],
        testimony: TEXT,
        anonymous: true,
      }).expect(200);
      expect(same.body.testimony).toEqual({ id: tst1, status: 'APPROVED' });
      expect((await published(t1)).items[0].author.displayName).toBe(
        'Un fidèle',
      );
      const edited = await react(tok('u1'), t1, {
        reasons: ['CONSOLED'],
        testimony: `${TEXT} Merci pasteur.`,
      }).expect(200);
      expect(edited.body.testimony).toEqual({ id: tst1, status: 'PENDING' });
      expect((await published(t1)).items).toHaveLength(0);
      await moderate(tok('staff'), tst1, 'approve').expect(200);
      expect((await published(t1)).items).toHaveLength(1);
    });

    it('reject : motif obligatoire, communiqué au fidèle', async () => {
      const res = await react(tok('u4'), t1, {
        reasons: ['ANSWERED'],
        testimony: 'Prenez ce message et vous serez guéri à coup sûr.',
      }).expect(200);
      const id = res.body.testimony.id as string;
      await moderate(pastorA, id, 'reject').expect(400);
      const rejected = await moderate(
        pastorA,
        id,
        'reject',
        'Contient une promesse médicale',
      ).expect(200);
      expect(rejected.body).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Contient une promesse médicale',
      });
      const state = await impact(t1, tok('u4'));
      expect(state.mine?.testimony).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Contient une promesse médicale',
      });
      expect((await published(t1)).items.map((t) => t.id)).not.toContain(id);
      const list = await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies`)
        .query({ status: 'REJECTED' })
        .set(bearer(pastorA))
        .expect(200);
      expect(list.body.items.map((t: ModerationItem) => t.id)).toEqual([id]);
    });

    it('anonyme ou sans prénom : « Un fidèle »', async () => {
      const res = await react(tok('u7'), t2, {
        reasons: ['FREED'],
        testimony: 'Je me suis senti libéré de la peur qui me paralysait.',
      }).expect(200);
      await moderate(pastorA, res.body.testimony.id, 'approve').expect(200);
      const page = await published(t2);
      expect(page.items[0].author.displayName).toBe('Un fidèle');
    });

    it('3 signalements → masquage automatique ; l’église peut republier', async () => {
      await api()
        .post(`/api/v1/testimonies/${tst1}/report`)
        .set(bearer(tok('u1')))
        .send({})
        .expect(400);
      for (const key of ['u2', 'u3', 'u2', 'u5']) {
        const res = await api()
          .post(`/api/v1/testimonies/${tst1}/report`)
          .set(bearer(tok(key)))
          .send({ reason: 'Hors sujet' })
          .expect(200);
        expect(res.body).toEqual({ reported: true });
        if (key === 'u3') {
          // 2 signalements distincts (u2 en double) : encore visible
          expect((await published(t1)).items).toHaveLength(1);
        }
      }
      expect((await published(t1)).items).toHaveLength(0);
      expect(
        await prisma.auditLog.count({
          where: { entityId: tst1, action: 'testimony.auto_hide' },
        }),
      ).toBe(1);
      // Plus signalable une fois masqué
      await api()
        .post(`/api/v1/testimonies/${tst1}/report`)
        .set(bearer(tok('u6')))
        .send({})
        .expect(404);
      const list = await api()
        .get(`/api/v1/organizations/${orgA.id}/testimonies`)
        .query({ status: 'APPROVED' })
        .set(bearer(pastorA))
        .expect(200);
      const item = (list.body.items as ModerationItem[]).find(
        (t) => t.id === tst1,
      );
      expect(item?.hidden).toMatchObject({ isHidden: true, byAdmin: false });
      expect(item?.reports.count).toBe(3);
      await moderate(pastorA, tst1, 'approve').expect(200);
      expect((await published(t1)).items.map((t) => t.id)).toContain(tst1);
    });

    it('Super Admin : liste globale, masquer avec motif, réafficher, journal', async () => {
      const list = await api()
        .get('/api/v1/admin/testimonies')
        .query({ organizationId: orgA.id, status: 'APPROVED' })
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.total).toBe(2);
      await api()
        .get('/api/v1/admin/testimonies')
        .set(bearer(pastorA))
        .expect(403);
      await api()
        .patch(`/api/v1/admin/testimonies/${tst1}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: true })
        .expect(400);
      const hidden = await api()
        .patch(`/api/v1/admin/testimonies/${tst1}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: true, reason: 'Informations personnelles' })
        .expect(200);
      expect(hidden.body.hidden).toMatchObject({
        isHidden: true,
        byAdmin: true,
        reason: 'Informations personnelles',
      });
      expect((await published(t1)).items.map((t) => t.id)).not.toContain(tst1);
      // L'église ne peut pas republier un témoignage retiré par Eclesify
      await moderate(pastorA, tst1, 'approve').expect(403);
      const hiddenOnly = await api()
        .get('/api/v1/admin/testimonies')
        .query({ organizationId: orgA.id, hidden: 'true' })
        .set(bearer(superAdmin))
        .expect(200);
      expect(hiddenOnly.body.items.map((t: ModerationItem) => t.id)).toEqual([
        tst1,
      ]);
      await api()
        .patch(`/api/v1/admin/testimonies/${tst1}/visibility`)
        .set(bearer(superAdmin))
        .send({ hidden: false })
        .expect(200);
      expect((await published(t1)).items.map((t) => t.id)).toContain(tst1);
      const actions = await prisma.auditLog.findMany({
        where: { entityId: tst1, action: { startsWith: 'testimony.admin_' } },
        select: { action: true },
      });
      expect(actions.map((a) => a.action).sort()).toEqual([
        'testimony.admin_hide',
        'testimony.admin_unhide',
      ]);
    });

    it('statistiques de la fiche prédication (équipe uniquement)', async () => {
      const res = await api()
        .get(`/api/v1/teachings/${t1}/impact/stats`)
        .set(bearer(tok('treasurer')))
        .expect(200);
      expect(res.body).toMatchObject({
        helpedCount: 2,
        testimonies: { PENDING: 0, APPROVED: 1, REJECTED: 1 },
      });
      await api()
        .get(`/api/v1/teachings/${t1}/impact/stats`)
        .set(bearer(tok('u2')))
        .expect(403);
    });

    it('retirer la réaction retire le témoignage', async () => {
      await api()
        .delete(`/api/v1/teachings/${t2}/impact`)
        .set(bearer(tok('u7')))
        .expect(200);
      expect((await published(t2)).items).toHaveLength(0);
    });
  });

  describe('Limites par personne', () => {
    it('10 réactions par minute, 5 témoignages par heure', async () => {
      for (let i = 0; i < 5; i++) {
        await react(tok('flood'), t2, {
          reasons: ['CONSOLED'],
          testimony: `Version ${i} de mon témoignage sur ce beau message.`,
        }).expect(200);
      }
      const tooMany = await react(tok('flood'), t2, {
        reasons: ['CONSOLED'],
        testimony: 'Encore une version de mon témoignage, la sixième.',
      }).expect(429);
      expect(tooMany.body.message).toContain('réessayez');
      for (let i = 0; i < 5; i++) {
        await react(tok('flood'), t2, { reasons: ['FREED'] }).expect(200);
      }
      await react(tok('flood'), t2, { reasons: ['FREED'] }).expect(429);
      await api()
        .delete(`/api/v1/teachings/${t2}/impact`)
        .set(bearer(tok('flood')))
        .expect(429);
    });
  });

  describe('Vitrine, besoins et charte', () => {
    it('featured : au plus 2 témoignages par église', async () => {
      for (const [i, key] of ['u2', 'u3', 'u5'].entries()) {
        const res = await react(tok(key), bTeachings[i], {
          reasons: ['STRENGTHENED'],
          testimony: `Témoignage numéro ${i + 1} : ce message m'a fortifié.`,
        }).expect(200);
        await moderate(pastorB, res.body.testimony.id, 'approve').expect(200);
      }
      // Toute la vitrine (au-delà de la limite HTTP) : ministère B présent, 2 au plus
      const all = await app.get(TestimoniesService).featured({ limit: 1000 });
      const ofB = all.items.filter(
        (t) => t.teaching.branch.organization.id === orgB.id,
      );
      expect(ofB).toHaveLength(2);
      const ofA = all.items.filter(
        (t) => t.teaching.branch.organization.id === orgA.id,
      );
      expect(ofA.map((t) => t.id)).toHaveLength(1);

      const res = await api()
        .get('/api/v1/testimonies/featured')
        .query({ limit: 10 })
        .expect(200);
      const items = res.body.items as TestimonyPublic[];
      expect(items.length).toBeLessThanOrEqual(10);
      const perOrg = new Map<string, number>();
      for (const t of items) {
        const org = t.teaching.branch.organization.id;
        perOrg.set(org, (perOrg.get(org) ?? 0) + 1);
      }
      expect(Math.max(0, ...perOrg.values())).toBeLessThanOrEqual(2);
      // Même ordre toute la journée
      const again = await api()
        .get('/api/v1/testimonies/featured')
        .query({ limit: 10 })
        .expect(200);
      expect(again.body.items.map((t: TestimonyPublic) => t.id)).toEqual(
        items.map((t) => t.id),
      );
    });

    it('pagination par curseur', async () => {
      // Deux témoignages publiés sur B1 : u6 s'ajoute à u2
      const res = await react(tok('u6'), bTeachings[0], {
        reasons: ['ANSWERED'],
        testimony: 'Ce message a répondu à la question que je me posais.',
      }).expect(200);
      await moderate(pastorB, res.body.testimony.id, 'approve').expect(200);
      const first = await api()
        .get(`/api/v1/teachings/${bTeachings[0]}/testimonies`)
        .query({ limit: 1 })
        .expect(200);
      expect(first.body.items).toHaveLength(1);
      expect(first.body.nextCursor).toBe(first.body.items[0].id);
      const second = await api()
        .get(`/api/v1/teachings/${bTeachings[0]}/testimonies`)
        .query({ limit: 1, cursor: first.body.nextCursor })
        .expect(200);
      expect(second.body.items).toHaveLength(1);
      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
      expect(second.body.nextCursor).toBeNull();
    });

    it('« Voir tout » : tous les témoignages publiés, du plus récent au plus ancien, par pages', async () => {
      const all: TestimonyPublic[] = [];
      let cursor: string | null = null;
      do {
        const res = await api()
          .get('/api/v1/testimonies')
          .query({ limit: 2, ...(cursor ? { cursor } : {}) })
          .expect(200);
        const items = res.body.items as TestimonyPublic[];
        expect(items.length).toBeLessThanOrEqual(2);
        all.push(...items);
        cursor = res.body.nextCursor as string | null;
      } while (cursor);
      const ids = all.map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
      const published = await prisma.testimony.count({
        where: { AND: [publishedTestimony(), { id: { in: ids } }] },
      });
      expect(published).toBe(ids.length);
      const dates = all.map((t) => new Date(t.createdAt).getTime());
      expect([...dates].sort((a, b) => b - a)).toEqual(dates);
      // Plus large que la vitrine (pas de limite par église)
      const featured = await api()
        .get('/api/v1/testimonies/featured')
        .query({ limit: 30 })
        .expect(200);
      expect(all.length).toBeGreaterThanOrEqual(featured.body.items.length);
    });

    it('besoins « Pour ce que vous vivez »', async () => {
      const res = await api().get('/api/v1/catalog/needs').expect(200);
      const items = res.body.items as {
        slug: string;
        label: string;
        shortLabel: string;
        icon: string;
        themeSlug: string;
      }[];
      expect(items.map((n) => n.slug)).toEqual(
        expect.arrayContaining([
          'deuil',
          'anxiete',
          'couple',
          'finances',
          'maladie',
          'doute',
          'pardon',
          'nouveau-croyant',
          'jeunesse',
        ]),
      );
      expect(items.find((n) => n.slug === 'deuil')).toMatchObject({
        label: 'Je traverse un deuil',
        shortLabel: 'Deuil',
        themeSlug: 'deuil',
      });
      expect(items.find((n) => n.slug === 'couple')?.themeSlug).toBe(
        'famille-couple',
      );
      // Chaque besoin ouvre un thème public existant
      const themes = await api().get('/api/v1/catalog/themes').expect(200);
      const slugs = new Set(
        (themes.body as { slug: string }[]).map((t) => t.slug),
      );
      for (const n of items) expect(slugs.has(n.themeSlug)).toBe(true);
    });

    it('charte', async () => {
      const res = await api().get('/api/v1/testimonies/charter').expect(200);
      expect(res.body.text).toContain('promesse');
      expect(res.body.text).toContain('relit');
    });
  });
});

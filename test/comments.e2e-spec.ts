import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

type Author = {
  id: string;
  name: string;
  avatarUrl: string | null;
  badge: 'PREACHER' | 'CHURCH_STAFF' | null;
};

type Comment = {
  id: string;
  parentId: string | null;
  body: string;
  createdAt: string;
  editedAt: string | null;
  likeCount: number;
  likedByMe: boolean;
  replyCount: number;
  isPinned: boolean;
  isDeleted: boolean;
  author: Author | null;
  isMine: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

type CommentPage = {
  items: Comment[];
  total: number;
  page: number;
  limit: number;
  commentsEnabled: boolean;
};

type ModerationItem = {
  id: string;
  body: string;
  status: string;
  hiddenReason: string | null;
  isPinned: boolean;
  teaching: { id: string; title: string };
  organization: { id: string; name: string };
  author: { id: string; name: string };
  reports: {
    count: number;
    reasons: Record<string, number>;
    notes: string[];
  };
};

/**
 * Commentaires : publication, réponses, modification, suppression, J'aime, signalements,
 * modération et activation par enseignement. Données isolées par ministère (nom unique).
 */
describe('Commentaires (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = async (token: string) =>
    (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
      .id as string;

  const tag = `Com${Date.now()}`;
  let superAdmin: string;
  let pastorA: string;
  let pastorAId: string;
  let pastorB: string;
  let orgA: { id: string; branchId: string };
  let orgB: { id: string; branchId: string };
  let t1: string;
  let t2: string;
  let draft: string;
  const users: Record<string, { id: string; token: string }> = {};

  /** Fidèle créé directement en base (évite la limite de connexions OTP par minute). */
  const believer = async (
    key: string,
    firstName: string | null,
    lastName: string | null,
  ) => {
    const u = await prisma.user.create({
      data: { phone: `+225${randomCiPhone()}`, firstName, lastName },
    });
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken };
  };
  const tok = (key: string) => users[key].token;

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
    status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED',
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
        status,
        publishedAt:
          status === 'PUBLISHED' ? new Date(Date.now() - 60_000) : null,
      },
    });
    return t.id;
  };

  const post = (
    token: string,
    teachingId: string,
    body: string,
    parentId?: string,
  ) =>
    api()
      .post(`/api/v1/teachings/${teachingId}/comments`)
      .set(bearer(token))
      .send({ body, parentId });

  const list = async (
    teachingId: string,
    query: Record<string, string | number> = {},
    token?: string,
  ) => {
    const req = api()
      .get(`/api/v1/catalog/teachings/${teachingId}/comments`)
      .query(query);
    if (token) req.set(bearer(token));
    return (await req.expect(200)).body as CommentPage;
  };

  const replies = async (commentId: string, token?: string) => {
    const req = api().get(`/api/v1/catalog/comments/${commentId}/replies`);
    if (token) req.set(bearer(token));
    return (await req.expect(200)).body as {
      items: Comment[];
      total: number;
    };
  };

  const moderate = (
    token: string,
    id: string,
    action: string,
    reason?: string,
  ) =>
    api()
      .patch(`/api/v1/comments/${id}/moderation`)
      .set(bearer(token))
      .send({ action, reason });

  const commentCount = async (teachingId: string) =>
    (await api().get(`/api/v1/catalog/teachings/${teachingId}`).expect(200))
      .body.commentCount as number;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    pastorA = await loginWithOtp(app, randomCiPhone());
    pastorB = await loginWithOtp(app, randomCiPhone());
    pastorAId = await me(pastorA);
    const pastorBId = await me(pastorB);
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(pastorA))
      .send({ firstName: 'Paul', lastName: 'Yao' })
      .expect(200);

    orgA = await createOrg(pastorA, `${tag} Ministère A`);
    orgB = await createOrg(pastorB, `${tag} Ministère B`);
    t1 = await createTeaching(orgA, pastorAId, 'T1');
    t2 = await createTeaching(orgA, pastorAId, 'T2');
    draft = await createTeaching(orgA, pastorAId, 'Brouillon', 'DRAFT');
    await createTeaching(orgB, pastorBId, 'B1');

    for (const [key, first, last] of [
      ['u1', 'Awa', 'Koné'],
      ['u2', 'Marc', 'Diallo'],
      ['u3', null, null],
      ['u4', 'Ruth', 'Bamba'],
      ['u5', 'Eli', 'Touré'],
      ['u6', 'Anne', 'Kra'],
      ['flood', 'Flo', 'Od'],
      ['staff', 'Sara', 'Gbagbo'],
      ['treasurer', 'Tom', 'Aka'],
    ] as const) {
      await believer(key, first, last);
    }
    users.pastorA = { id: pastorAId, token: pastorA };
    users.pastorB = { id: pastorBId, token: pastorB };
    // Équipe du ministère A : un prédicateur (peut modérer) et un trésorier (ne peut pas)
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
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Publication et lecture', () => {
    let c1: string;

    it('publie un commentaire (texte nettoyé) et le présente', async () => {
      const res = await post(
        tok('u1'),
        t1,
        '   Amen, merci pasteur !  ',
      ).expect(201);
      const c = res.body as Comment;
      c1 = c.id;
      expect(c).toMatchObject({
        body: 'Amen, merci pasteur !',
        parentId: null,
        likeCount: 0,
        likedByMe: false,
        replyCount: 0,
        isPinned: false,
        isDeleted: false,
        editedAt: null,
        isMine: true,
        canEdit: true,
        canDelete: true,
        author: { id: users.u1.id, name: 'Awa K.', badge: null },
      });
    });

    it('liste publique sans connexion', async () => {
      const page = await list(t1);
      expect(page).toMatchObject({
        total: 1,
        page: 1,
        limit: 20,
        commentsEnabled: true,
      });
      expect(page.items[0]).toMatchObject({
        id: c1,
        isMine: false,
        canDelete: false,
        canEdit: false,
      });
      expect(await commentCount(t1)).toBe(1);
    });

    it('badges : prédicateur de l’enseignement, équipe de l’église, autre église', async () => {
      const preacher = (
        await post(pastorA, t1, 'Que Dieu vous bénisse').expect(201)
      ).body as Comment;
      expect(preacher.author).toMatchObject({
        name: 'Paul Yao',
        badge: 'PREACHER',
      });
      const staff = (
        await post(tok('staff'), t1, 'Bienvenue à tous').expect(201)
      ).body as Comment;
      expect(staff.author).toMatchObject({
        name: 'Sara Gbagbo',
        badge: 'CHURCH_STAFF',
      });
      const other = (await post(pastorB, t1, 'Belle prédication').expect(201))
        .body as Comment;
      expect(other.author?.badge).toBeNull();
      // Profil vide
      const anon = (await post(tok('u3'), t1, 'Gloire à Dieu').expect(201))
        .body as Comment;
      expect(anon.author?.name).toBe('Fidèle');
    });

    it('refuse un texte vide, trop long, trop de liens ou un doublon', async () => {
      await post(tok('u2'), t1, '    ').expect(400);
      await post(tok('u2'), t1, 'a'.repeat(1001)).expect(400);
      await post(tok('u2'), t1, 'https://a.ci http://b.ci www.c.ci').expect(
        400,
      );
      await post(tok('u2'), t1, 'Deux liens https://a.ci www.b.ci').expect(201);
      await post(tok('u2'), t1, 'Deux liens https://a.ci www.b.ci').expect(409);
      await api()
        .post(`/api/v1/teachings/${t1}/comments`)
        .send({ body: 'Sans compte' })
        .expect(401);
    });

    it('enseignement non publié : 404', async () => {
      await post(tok('u2'), draft, 'Bonjour').expect(404);
      await api()
        .get(`/api/v1/catalog/teachings/${draft}/comments`)
        .expect(404);
    });
  });

  describe('Réponses (un seul niveau)', () => {
    let top: string;
    let reply: string;

    it('une réponse à une réponse est rattachée au commentaire principal', async () => {
      top = (await post(tok('u4'), t2, 'Question sur Jean 3').expect(201)).body
        .id as string;
      reply = (await post(tok('u5'), t2, 'Première réponse', top).expect(201))
        .body.id as string;
      const nested = (
        await post(tok('u6'), t2, 'Réponse à la réponse', reply).expect(201)
      ).body as Comment;
      expect(nested.parentId).toBe(top);

      const page = await list(t2);
      expect(page.total).toBe(1);
      expect(page.items[0]).toMatchObject({ id: top, replyCount: 2 });
      const r = await replies(top);
      expect(r.total).toBe(2);
      expect(r.items.map((i) => i.body)).toEqual([
        'Première réponse',
        'Réponse à la réponse',
      ]);
      expect(await commentCount(t2)).toBe(3);
    });

    it('un commentaire d’un autre enseignement ne peut pas être parent', async () => {
      await post(tok('u6'), t1, 'Mauvais parent', top).expect(404);
    });

    it('supprimer une réponse met à jour le compteur', async () => {
      await api()
        .delete(`/api/v1/comments/${reply}`)
        .set(bearer(tok('u5')))
        .expect(200, { id: reply, deleted: true });
      expect((await list(t2)).items[0].replyCount).toBe(1);
      expect((await replies(top)).total).toBe(1);
    });

    it('un commentaire supprimé qui a des réponses reste en place, anonymisé', async () => {
      await api()
        .delete(`/api/v1/comments/${top}`)
        .set(bearer(tok('u4')))
        .expect(200);
      const page = await list(t2, {}, tok('u4'));
      expect(page.total).toBe(1);
      expect(page.items[0]).toMatchObject({
        id: top,
        isDeleted: true,
        body: 'Commentaire supprimé',
        author: null,
        isMine: false,
        canDelete: false,
        replyCount: 1,
      });
      expect((await replies(top)).total).toBe(1);
      // Plus de réponse possible sous un commentaire supprimé
      await post(tok('u6'), t2, 'Encore une', top).expect(400);
      await api()
        .delete(`/api/v1/comments/${top}`)
        .set(bearer(tok('u4')))
        .expect(404);
    });
  });

  describe('Modification et suppression', () => {
    let c: string;

    it('seul l’auteur modifie, dans les 15 minutes', async () => {
      c = (await post(tok('u6'), t1, 'Texte initial').expect(201)).body
        .id as string;
      const edited = (
        await api()
          .patch(`/api/v1/comments/${c}`)
          .set(bearer(tok('u6')))
          .send({ body: ' Texte corrigé ' })
          .expect(200)
      ).body as Comment;
      expect(edited.body).toBe('Texte corrigé');
      expect(edited.editedAt).not.toBeNull();
      await api()
        .patch(`/api/v1/comments/${c}`)
        .set(bearer(tok('u2')))
        .send({ body: 'Pirate' })
        .expect(403);
      // Publié il y a 16 minutes : délai dépassé
      await prisma.comment.update({
        where: { id: c },
        data: { createdAt: new Date(Date.now() - 16 * 60_000) },
      });
      await api()
        .patch(`/api/v1/comments/${c}`)
        .set(bearer(tok('u6')))
        .send({ body: 'Trop tard' })
        .expect(403);
      const mine = (await list(t1, {}, tok('u6'))).items.find(
        (i) => i.id === c,
      );
      expect(mine).toMatchObject({
        isMine: true,
        canEdit: false,
        canDelete: true,
      });
    });

    it('droits de suppression : autre fidèle, autre église, trésorier refusés', async () => {
      for (const key of ['u2', 'pastorB', 'treasurer']) {
        await api()
          .delete(`/api/v1/comments/${c}`)
          .set(bearer(tok(key)))
          .expect(403);
      }
    });

    it('la modération de l’église voit canDelete et peut supprimer (journalisé)', async () => {
      const seen = (await list(t1, {}, tok('staff'))).items.find(
        (i) => i.id === c,
      );
      expect(seen?.canDelete).toBe(true);
      await api()
        .delete(`/api/v1/comments/${c}`)
        .set(bearer(tok('staff')))
        .expect(200);
      expect((await list(t1)).items.some((i) => i.id === c)).toBe(false);
      const log = await prisma.auditLog.findFirst({
        where: { action: 'comment.delete', entityId: c },
      });
      expect(log?.actorId).toBe(users.staff.id);
    });

    it('le Super Admin peut supprimer partout', async () => {
      const id = (await post(tok('u6'), t1, 'À supprimer').expect(201)).body
        .id as string;
      await api()
        .delete(`/api/v1/comments/${id}`)
        .set(bearer(superAdmin))
        .expect(200);
    });
  });

  describe("J'aime et tri", () => {
    let a: string;
    let b: string;
    let c: string;
    let t3: string;

    beforeAll(async () => {
      t3 = await createTeaching(orgA, pastorAId, 'T3');
      a = (await post(tok('u1'), t3, 'Premier').expect(201)).body.id as string;
      b = (await post(tok('u2'), t3, 'Deuxième').expect(201)).body.id as string;
      c = (await post(tok('u3'), t3, 'Troisième').expect(201)).body
        .id as string;
    });

    it('aimer est idempotent', async () => {
      const like = (token: string) =>
        api().put(`/api/v1/comments/${a}/like`).set(bearer(token)).expect(200);
      expect((await like(tok('u4'))).body).toEqual({
        commentId: a,
        likedByMe: true,
        likeCount: 1,
      });
      expect((await like(tok('u4'))).body.likeCount).toBe(1);
      expect((await like(tok('u5'))).body.likeCount).toBe(2);
      const page = await list(t3, {}, tok('u4'));
      expect(page.items.find((i) => i.id === a)?.likedByMe).toBe(true);
      const un = await api()
        .delete(`/api/v1/comments/${a}/like`)
        .set(bearer(tok('u5')))
        .expect(200);
      expect(un.body).toEqual({ commentId: a, likedByMe: false, likeCount: 1 });
    });

    it('top : les plus aimés d’abord ; recent : les plus récents', async () => {
      expect((await list(t3, { sort: 'top' })).items.map((i) => i.id)).toEqual([
        a,
        c,
        b,
      ]);
      expect(
        (await list(t3, { sort: 'recent' })).items.map((i) => i.id),
      ).toEqual([c, b, a]);
      await api()
        .get(`/api/v1/catalog/teachings/${t3}/comments`)
        .query({ sort: 'old' })
        .expect(400);
    });

    it('épingler : un seul commentaire principal, en tête du tri top', async () => {
      const pinned = await moderate(pastorA, b, 'pin').expect(200);
      expect(pinned.body.isPinned).toBe(true);
      expect((await list(t3)).items.map((i) => i.id)).toEqual([b, a, c]);
      await moderate(pastorA, c, 'pin').expect(200);
      const page = await list(t3);
      expect(page.items[0].id).toBe(c);
      expect(page.items.filter((i) => i.isPinned)).toHaveLength(1);
      // Une réponse ne peut pas être épinglée
      const reply = (await post(tok('u4'), t3, 'Réponse', a).expect(201)).body
        .id as string;
      await moderate(pastorA, reply, 'pin').expect(400);
      await moderate(pastorA, c, 'unpin').expect(200);
      expect((await list(t3)).items[0].id).toBe(a);
    });
  });

  describe('Signalements et modération', () => {
    let target: string;
    let t4: string;

    beforeAll(async () => {
      t4 = await createTeaching(orgA, pastorAId, 'T4');
      target = (await post(tok('u1'), t4, 'Message douteux').expect(201)).body
        .id as string;
    });

    it('on ne signale pas son propre commentaire ; signaler est idempotent', async () => {
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u1')))
        .send({ reason: 'SPAM' })
        .expect(400);
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u2')))
        .send({ reason: 'NOPE' })
        .expect(400);
      for (let i = 0; i < 2; i++) {
        const res = await api()
          .post(`/api/v1/comments/${target}/report`)
          .set(bearer(tok('u2')))
          .send({ reason: 'SPAM', note: 'Publicité' })
          .expect(201);
        expect(res.body).toEqual({ commentId: target, reported: true });
      }
      expect((await list(t4)).total).toBe(1);
    });

    it('masqué automatiquement au 3e signalement distinct, en attente de vérification', async () => {
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u3')))
        .send({ reason: 'abuse' })
        .expect(201);
      expect((await list(t4)).total).toBe(1);
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u4')))
        .send({ reason: 'SPAM' })
        .expect(201);
      expect((await list(t4)).total).toBe(0);
      expect(await commentCount(t4)).toBe(0);

      const res = await api()
        .get(`/api/v1/organizations/${orgA.id}/comments`)
        .query({ status: 'REPORTED', teachingId: t4 })
        .set(bearer(pastorA))
        .expect(200);
      const item = (res.body.items as ModerationItem[])[0];
      expect(item).toMatchObject({
        id: target,
        status: 'HIDDEN',
        teaching: { id: t4, title: `${tag} T4` },
        organization: { id: orgA.id },
        author: { id: users.u1.id, name: 'Awa Koné' },
        reports: {
          count: 3,
          reasons: { SPAM: 2, ABUSE: 1, HATE: 0, OFF_TOPIC: 0, OTHER: 0 },
          notes: ['Publicité'],
        },
      });
      expect(item.hiddenReason).toContain('automatiquement');
      expect(res.body.counts).toEqual({ VISIBLE: 0, HIDDEN: 1, REPORTED: 1 });
    });

    it('réafficher traite les signalements', async () => {
      await moderate(tok('u2'), target, 'unhide').expect(403);
      await moderate(pastorB, target, 'unhide').expect(403);
      await moderate(tok('treasurer'), target, 'unhide').expect(403);
      const res = await moderate(tok('staff'), target, 'unhide').expect(200);
      expect(res.body).toMatchObject({
        status: 'VISIBLE',
        hiddenReason: null,
        reports: { count: 0 },
      });
      expect((await list(t4)).total).toBe(1);
      const reported = await api()
        .get(`/api/v1/organizations/${orgA.id}/comments`)
        .query({ status: 'REPORTED', teachingId: t4 })
        .set(bearer(pastorA))
        .expect(200);
      expect(reported.body.total).toBe(0);
      const log = await prisma.auditLog.findFirst({
        where: { action: 'comment.unhide', entityId: target },
      });
      expect(log?.actorId).toBe(users.staff.id);
    });

    it('masquer avec un motif, puis Super Admin', async () => {
      const hidden = await moderate(
        pastorA,
        target,
        'hide',
        'Hors sujet',
      ).expect(200);
      expect(hidden.body).toMatchObject({
        status: 'HIDDEN',
        hiddenReason: 'Hors sujet',
      });
      await api()
        .put(`/api/v1/comments/${target}/like`)
        .set(bearer(tok('u2')))
        .expect(404);
      await api().get(`/api/v1/catalog/comments/${target}/replies`).expect(404);
      await moderate(superAdmin, target, 'unhide').expect(200);
      await moderate(pastorA, target, 'jump').expect(400);
    });

    it('signalements ignorés (dismiss) : le commentaire reste visible', async () => {
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u5')))
        .send({ reason: 'OTHER' })
        .expect(201);
      const before = await api()
        .get(`/api/v1/organizations/${orgA.id}/comments`)
        .query({ status: 'REPORTED', teachingId: t4 })
        .set(bearer(pastorA))
        .expect(200);
      expect(before.body.total).toBe(1);
      const res = await moderate(pastorA, target, 'dismiss').expect(200);
      expect(res.body).toMatchObject({
        status: 'VISIBLE',
        reports: { count: 0 },
      });
    });

    it('liste de modération : droits par église', async () => {
      const url = `/api/v1/organizations/${orgA.id}/comments`;
      await api()
        .get(url)
        .set(bearer(tok('staff')))
        .expect(200);
      await api().get(url).set(bearer(superAdmin)).expect(200);
      await api()
        .get(url)
        .set(bearer(tok('treasurer')))
        .expect(403);
      await api().get(url).set(bearer(pastorB)).expect(403);
      await api()
        .get(url)
        .set(bearer(tok('u1')))
        .expect(403);
      const visible = await api()
        .get(url)
        .query({ status: 'VISIBLE', teachingId: t4 })
        .set(bearer(pastorA))
        .expect(200);
      expect(visible.body.total).toBe(1);
    });

    it('console Super Admin : tous les ministères', async () => {
      await api()
        .post(`/api/v1/comments/${target}/report`)
        .set(bearer(tok('u6')))
        .send({ reason: 'HATE' })
        .expect(201);
      await api()
        .get('/api/v1/admin/comments')
        .set(bearer(pastorA))
        .expect(403);
      const res = await api()
        .get('/api/v1/admin/comments')
        .query({ status: 'REPORTED', organizationId: orgA.id })
        .set(bearer(superAdmin))
        .expect(200);
      const ids = (res.body.items as ModerationItem[]).map((i) => i.id);
      expect(ids).toContain(target);
      const other = await api()
        .get('/api/v1/admin/comments')
        .query({ status: 'REPORTED', organizationId: orgB.id })
        .set(bearer(superAdmin))
        .expect(200);
      expect(other.body.total).toBe(0);
    });
  });

  describe('Activation par enseignement', () => {
    it('désactivés : lecture vide, publication refusée, compteur à 0', async () => {
      expect(await commentCount(t1)).toBeGreaterThan(0);
      const updated = await api()
        .patch(`/api/v1/teachings/${t1}`)
        .set(bearer(pastorA))
        .send({ commentsEnabled: false })
        .expect(200);
      expect(updated.body.commentsEnabled).toBe(false);
      await api()
        .patch(`/api/v1/teachings/${t1}`)
        .set(bearer(tok('u1')))
        .send({ commentsEnabled: true })
        .expect(403);
      expect(await list(t1)).toMatchObject({
        items: [],
        total: 0,
        commentsEnabled: false,
      });
      await post(tok('u5'), t1, 'Encore là ?').expect(403);
      expect(await commentCount(t1)).toBe(0);
      const log = await prisma.auditLog.findFirst({
        where: { action: 'teaching.comments_disable', entityId: t1 },
      });
      expect(log).not.toBeNull();

      await api()
        .patch(`/api/v1/teachings/${t1}`)
        .set(bearer(pastorA))
        .send({ commentsEnabled: true })
        .expect(200);
      expect((await list(t1)).total).toBeGreaterThan(0);
    });

    it('back-office : compteur et statistiques', async () => {
      const res = await api()
        .get(`/api/v1/teachings/${t1}`)
        .set(bearer(pastorA))
        .expect(200);
      expect(res.body.commentsEnabled).toBe(true);
      expect(res.body.commentCount).toBeGreaterThan(0);
      // Hors équipe : u1, u3, u2 et le pasteur B (autre église) comptent
      expect(res.body.stats.comments).toBeGreaterThanOrEqual(4);
      const dash = await api()
        .get(`/api/v1/organizations/${orgA.id}/dashboard`)
        .set(bearer(pastorA))
        .expect(200);
      expect(dash.body.engagement.comments).toBeGreaterThan(0);
    });
  });

  describe('Limites de publication', () => {
    it('5 commentaires par minute et par fidèle', async () => {
      for (let i = 1; i <= 5; i++) {
        await post(tok('flood'), t2, `Message ${i}`).expect(201);
      }
      await post(tok('flood'), t2, 'Message 6').expect(429);
      // Les autres fidèles ne sont pas concernés
      await post(tok('u2'), t2, 'Toujours possible').expect(201);
    });
  });
});

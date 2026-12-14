import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

/** Navigateur ordinaire (les robots d'aperçu ne comptent pas comme des ouvertures). */
const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

type Teaching = {
  id: string;
  title: string;
  likeCount: number;
  likedByMe: boolean;
  themes: { slug: string }[];
  preacher: { id: string; name: string; title: string | null };
};

type RankingItem = Teaching & {
  rank: number;
  metrics: {
    score: number;
    listeners: number;
    likes: number;
    openedShares: number;
    previousListeners?: number;
  };
};

/**
 * J'aime, partages suivis, écoutes qualifiées, classements, prédicateurs, abonnements et thèmes.
 * La base de test garde ses données d'un passage à l'autre : tout est isolé par ministère
 * (nom unique) et les classements sont filtrés par organizationId.
 */
describe('Engagement : J’aime, partages, écoutes qualifiées, classements (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = async (token: string) =>
    (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
      .id as string;

  const tag = `Eng${Date.now()}`;
  const city = `Ville${tag}`;
  let superAdmin: string;
  let pastorA: string;
  let pastorAId: string;
  let pastorB: string;
  let staff: string;
  let staffId: string;
  let listener1: string;
  let listener2: string;
  let orgA: { id: string; slug: string; branchId: string };
  let orgB: { id: string; slug: string; branchId: string };
  // Ministère A : classements
  let t1: string;
  let t2: string;
  let t3: string;
  // Ministère B : J'aime et thèmes
  let b1: string;
  let b2: string;
  let draftB: string;

  const createOrg = async (token: string, name: string, orgCity?: string) => {
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(token))
      .send({ country: 'CI', name, city: orgCity })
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
    const row = await prisma.organization.findUniqueOrThrow({
      where: { id: org.body.id as string },
    });
    return {
      id: row.id,
      slug: row.slug,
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
        durationSec: 1200, // 20 min : qualifiée à partir de 5 min (25 %)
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

  const qualify = (
    id: string,
    body: { positionSec: number; deviceId?: string },
    token?: string,
  ) => {
    const req = api().post(`/api/v1/catalog/teachings/${id}/listens/qualify`);
    if (token) req.set(bearer(token));
    return req.send(body).expect(200);
  };

  const rankings = async (query: Record<string, string | number>) =>
    (await api().get('/api/v1/catalog/rankings').query(query).expect(200))
      .body as { type: string; formula: string; items: RankingItem[] };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    pastorA = await loginWithOtp(app, randomCiPhone());
    pastorB = await loginWithOtp(app, randomCiPhone());
    staff = await loginWithOtp(app, randomCiPhone());
    listener1 = await loginWithOtp(app, randomCiPhone());
    listener2 = await loginWithOtp(app, randomCiPhone());
    pastorAId = await me(pastorA);
    const pastorBId = await me(pastorB);
    staffId = await me(staff);

    // Nom de famille unique : la recherche de prédicateurs reste isolée
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(pastorA))
      .send({ firstName: 'Jean', lastName: `Kouassi${tag}` })
      .expect(200);

    orgA = await createOrg(pastorA, `${tag} Ministère A`, city);
    orgB = await createOrg(pastorB, `${tag} Ministère B`);
    // Membre de l'équipe du ministère A (sans enseignement)
    await prisma.branchRole.create({
      data: { userId: staffId, branchId: orgA.branchId, role: 'PREACHER' },
    });

    t1 = await createTeaching(orgA, pastorAId, 'T1');
    t2 = await createTeaching(orgA, pastorAId, 'T2');
    t3 = await createTeaching(orgA, pastorAId, 'T3');
    b1 = await createTeaching(orgB, pastorBId, 'B1');
    b2 = await createTeaching(orgB, pastorBId, 'B2');
    draftB = await createTeaching(orgB, pastorBId, 'Brouillon', 'DRAFT');
  });

  afterAll(async () => {
    await app.close();
  });

  describe("J'aime", () => {
    it('aimer est idempotent et visible dans le catalogue', async () => {
      const first = await api()
        .put(`/api/v1/me/likes/${b1}`)
        .set(bearer(listener1))
        .expect(200);
      expect(first.body).toEqual({
        teachingId: b1,
        likedByMe: true,
        likeCount: 1,
      });
      const again = await api()
        .put(`/api/v1/me/likes/${b1}`)
        .set(bearer(listener1))
        .expect(200);
      expect(again.body.likeCount).toBe(1);

      const mine = await api()
        .get(`/api/v1/catalog/teachings/${b1}`)
        .set(bearer(listener1))
        .expect(200);
      expect(mine.body).toMatchObject({ likeCount: 1, likedByMe: true });
      const anonymous = await api()
        .get(`/api/v1/catalog/teachings/${b1}`)
        .expect(200);
      expect(anonymous.body).toMatchObject({ likeCount: 1, likedByMe: false });
      const other = await api()
        .get(`/api/v1/catalog/teachings/${b1}`)
        .set(bearer(listener2))
        .expect(200);
      expect(other.body.likedByMe).toBe(false);
    });

    it('liste mes J’aime du plus récent au plus ancien, puis retire', async () => {
      await api()
        .put(`/api/v1/me/likes/${b2}`)
        .set(bearer(listener1))
        .expect(200);
      const list = await api()
        .get('/api/v1/me/likes')
        .set(bearer(listener1))
        .expect(200);
      const ids = (list.body.items as Teaching[]).map((t) => t.id);
      expect(ids.slice(0, 2)).toEqual([b2, b1]);
      expect(list.body.items[0]).toHaveProperty('likedAt');
      expect(list.body.items[0].likedByMe).toBe(true);

      const removed = await api()
        .delete(`/api/v1/me/likes/${b2}`)
        .set(bearer(listener1))
        .expect(200);
      expect(removed.body).toEqual({
        teachingId: b2,
        likedByMe: false,
        likeCount: 0,
      });
      await api()
        .delete(`/api/v1/me/likes/${b2}`)
        .set(bearer(listener1))
        .expect(200);
    });

    it('refuse un enseignement non publié et exige une connexion', async () => {
      await api()
        .put(`/api/v1/me/likes/${draftB}`)
        .set(bearer(listener1))
        .expect(404);
      await api().put(`/api/v1/me/likes/${b1}`).expect(401);
    });
  });

  describe('Écoutes qualifiées', () => {
    it('compte une écoute à partir de 25 %, une fois par appareil et par jour', async () => {
      const device = `dev-a-${tag}`;
      expect(
        (await qualify(t1, { positionSec: 100, deviceId: device })).body,
      ).toEqual({ qualified: false, counted: false });
      expect(
        (await qualify(t1, { positionSec: 300, deviceId: device })).body,
      ).toEqual({ qualified: true, counted: true });
      expect(
        (await qualify(t1, { positionSec: 900, deviceId: device })).body,
      ).toEqual({ qualified: true, counted: false });
      // Second appareil, via l'enregistrement d'écoute avec position
      await api()
        .post(`/api/v1/catalog/teachings/${t1}/listens`)
        .send({
          secondsListened: 400,
          positionSec: 400,
          deviceId: `dev-b-${tag}`,
        })
        .expect(204);
      expect(
        await prisma.qualifiedListen.count({ where: { teachingId: t1 } }),
      ).toBe(2);
    });

    it('compte les fidèles connectés via PUT /me/progress', async () => {
      await api()
        .put(`/api/v1/me/progress/${t1}`)
        .set(bearer(listener1))
        .send({ positionSec: 650 })
        .expect(200);
      await api()
        .put(`/api/v1/me/progress/${t1}`)
        .set(bearer(listener1))
        .send({ positionSec: 700 })
        .expect(200);
      await api()
        .put(`/api/v1/me/progress/${t2}`)
        .set(bearer(listener2))
        .send({ positionSec: 1200 })
        .expect(200);
      expect(
        await prisma.qualifiedListen.count({
          where: { teachingId: t1, userId: { not: null } },
        }),
      ).toBe(1);
    });

    it("enregistre l'équipe de l'église sans la compter", async () => {
      // Le personnel écoute, aime et partage T3 : rien ne doit compter
      await api()
        .put(`/api/v1/me/progress/${t3}`)
        .set(bearer(staff))
        .send({ positionSec: 1200 })
        .expect(200);
      await api().put(`/api/v1/me/likes/${t3}`).set(bearer(staff)).expect(200);
      await api()
        .put(`/api/v1/me/progress/${t3}`)
        .set(bearer(pastorA))
        .send({ positionSec: 1200 })
        .expect(200);
      expect(
        await prisma.qualifiedListen.count({ where: { teachingId: t3 } }),
      ).toBe(2);
    });

    it('expose listenCount (écoutes qualifiées hors équipe) en liste et en détail', async () => {
      const listenCountOf = async (id: string, organizationId: string) => {
        const detail = await api()
          .get(`/api/v1/catalog/teachings/${id}`)
          .expect(200);
        const list = await api()
          .get('/api/v1/catalog/teachings')
          .query({ organizationId, limit: 50 })
          .expect(200);
        const row = (
          list.body.items as { id: string; listenCount: number }[]
        ).find((t) => t.id === id);
        expect(row?.listenCount).toBe(detail.body.listenCount);
        return detail.body.listenCount as number;
      };
      // T1 : 2 appareils + 1 fidèle connecté (dédoublonnés par jour) ; T3 : seulement l'équipe
      expect(await listenCountOf(t1, orgA.id)).toBe(3);
      expect(await listenCountOf(t3, orgA.id)).toBe(0);

      // B2 : l'écoute du pasteur qui publie ne compte pas…
      expect(await listenCountOf(b2, orgB.id)).toBe(0);
      await api()
        .put(`/api/v1/me/progress/${b2}`)
        .set(bearer(pastorB))
        .send({ positionSec: 1200 })
        .expect(200);
      expect(await listenCountOf(b2, orgB.id)).toBe(0);
      // … ni une écoute trop courte …
      await qualify(b2, { positionSec: 10, deviceId: `dev-c-${tag}` });
      expect(await listenCountOf(b2, orgB.id)).toBe(0);
      // … une écoute qualifiée l'incrémente, une seule fois par jour et par auditeur
      await qualify(b2, { positionSec: 600, deviceId: `dev-c-${tag}` });
      await qualify(b2, { positionSec: 900, deviceId: `dev-c-${tag}` });
      expect(await listenCountOf(b2, orgB.id)).toBe(1);
    });
  });

  describe('Partages', () => {
    let code: string;

    it('crée un lien court et une page avec aperçu Open Graph', async () => {
      const res = await api()
        .post(`/api/v1/catalog/teachings/${t2}/shares`)
        .set(bearer(listener1))
        .send({ channel: 'whatsapp', deviceId: `dev-share-${tag}` })
        .expect(201);
      code = res.body.code as string;
      expect(code).toMatch(/^[A-Za-z0-9]{8}$/);
      expect(res.body).toMatchObject({
        teachingId: t2,
        channel: 'WHATSAPP',
        deepLink: `eclesify://app/t/${t2}`,
      });
      expect(res.body.url).toMatch(new RegExp(`/s/${code}$`));

      // Robot d'aperçu WhatsApp : page servie, ouverture ignorée
      const preview = await api()
        .get(`/s/${code}`)
        .set('User-Agent', 'WhatsApp/2.24.1 A')
        .expect(200);
      expect(preview.headers['content-type']).toMatch(/text\/html/);
      expect(preview.text).toContain(`og:title" content="${tag} T2"`);
      expect(preview.text).toContain(`eclesify://app/t/${t2}`);
      expect(preview.text).toContain('Kouassi');
      const share = await prisma.share.findUniqueOrThrow({ where: { code } });
      expect(
        await prisma.shareOpen.count({ where: { shareId: share.id } }),
      ).toBe(0);
    });

    it("n'en compte pas l'ouverture par son auteur", async () => {
      // Navigateur depuis la même adresse IP que l'auteur
      await api().get(`/s/${code}`).set('User-Agent', BROWSER_UA).expect(200);
      // Auteur dans l'app
      await api()
        .get(`/api/v1/share/${code}`)
        .set(bearer(listener1))
        .set('User-Agent', BROWSER_UA)
        .expect(200);
      const share = await prisma.share.findUniqueOrThrow({ where: { code } });
      const opens = await prisma.shareOpen.findMany({
        where: { shareId: share.id },
      });
      expect(opens.length).toBe(2);
      expect(opens.every((o) => o.selfOpen)).toBe(true);
      const ranking = await rankings({
        type: 'most_shared',
        organizationId: orgA.id,
      });
      expect(ranking.items).toEqual([]);
    });

    it("compte l'ouverture par quelqu'un d'autre, une fois par jour", async () => {
      const res = await api()
        .get(`/api/v1/share/${code}`)
        .set(bearer(listener2))
        .set('User-Agent', BROWSER_UA)
        .expect(200);
      expect(res.body).toMatchObject({ teachingId: t2, code });
      expect(res.body.teaching.id).toBe(t2);
      await api()
        .get(`/api/v1/share/${code}`)
        .set(bearer(listener2))
        .set('User-Agent', BROWSER_UA)
        .expect(200);
      const share = await prisma.share.findUniqueOrThrow({ where: { code } });
      expect(
        await prisma.shareOpen.count({
          where: { shareId: share.id, selfOpen: false },
        }),
      ).toBe(1);
    });

    it("ignore les partages de l'équipe et les liens inconnus", async () => {
      const res = await api()
        .post(`/api/v1/catalog/teachings/${t3}/shares`)
        .set(bearer(staff))
        .send({})
        .expect(201);
      await api()
        .get(`/api/v1/share/${res.body.code}`)
        .set(bearer(listener2))
        .set('User-Agent', BROWSER_UA)
        .expect(200);
      await api().get('/api/v1/share/inconnu00').expect(404);
      const missing = await api().get('/s/inconnu00').expect(404);
      expect(missing.text).toContain("n'est plus disponible");
    });
  });

  describe('Classements', () => {
    beforeAll(async () => {
      // T2 : un J'aime d'un fidèle ; T1 : un auditeur la semaine précédente
      await api()
        .put(`/api/v1/me/likes/${t2}`)
        .set(bearer(listener2))
        .expect(200);
      await prisma.qualifiedListen.create({
        data: {
          teachingId: t1,
          listenerKey: `d:ancien-${tag}`,
          day: new Date(Date.now() - 9 * 86_400_000),
          positionSec: 600,
          createdAt: new Date(Date.now() - 9 * 86_400_000),
        },
      });
    });

    it('tendances : auditeurs + 3 × J’aime + 5 × partages ouverts, sans l’équipe', async () => {
      const res = await rankings({ type: 'trending', organizationId: orgA.id });
      expect(res.formula).toContain('3 × J');
      expect(res.items.map((i) => i.id)).toEqual([t2, t1]);
      expect(res.items[0]).toMatchObject({
        rank: 1,
        metrics: { listeners: 1, likes: 1, openedShares: 1, score: 9 },
      });
      expect(res.items[1]).toMatchObject({
        rank: 2,
        metrics: { listeners: 3, likes: 0, openedShares: 0, score: 3 },
      });
      // T3 (activité de l'équipe uniquement) n'apparaît pas
      expect(res.items.find((i) => i.id === t3)).toBeUndefined();
      // Compteur d'écoutes depuis toujours (T2 : 1 ; T1 : 3 aujourd’hui + 1 il y a 9 jours)
      expect(
        res.items.map(
          (i) => (i as RankingItem & { listenCount: number }).listenCount,
        ),
      ).toEqual([1, 4]);
    });

    it('les plus aimées et les plus partagées', async () => {
      const liked = await rankings({
        type: 'most_liked',
        organizationId: orgA.id,
      });
      expect(liked.items.map((i) => i.id)).toEqual([t2]);
      const shared = await rankings({
        type: 'most_shared',
        organizationId: orgA.id,
      });
      expect(shared.items.map((i) => i.id)).toEqual([t2]);
      expect(shared.items[0].metrics.score).toBe(1);
    });

    it('en progression : croissance lissée avec un seuil minimum', async () => {
      const res = await rankings({ type: 'rising', organizationId: orgA.id });
      // T1 : 3 auditeurs contre 1 la semaine précédente → (3 − 1) / (1 + 3) = 0,5 ; T2 sous le seuil
      expect(res.items.map((i) => i.id)).toEqual([t1]);
      expect(res.items[0].metrics).toMatchObject({
        listeners: 3,
        previousListeners: 1,
        score: 0.5,
      });
    });

    it('filtre par ville et par thème', async () => {
      const byCity = await rankings({ city: city.toUpperCase() });
      expect(byCity.items.map((i) => i.id)).toEqual([t2, t1]);
      const otherCity = await rankings({
        city: `Ailleurs${tag}`,
        organizationId: orgA.id,
      });
      expect(otherCity.items).toEqual([]);

      await api()
        .patch(`/api/v1/teachings/${t1}`)
        .set(bearer(pastorA))
        .send({
          themeIds: [
            (
              await prisma.theme.findUniqueOrThrow({
                where: { slug: 'priere' },
              })
            ).id,
          ],
        })
        .expect(200);
      const byTheme = await rankings({
        theme: 'priere',
        organizationId: orgA.id,
      });
      expect(byTheme.items.map((i) => i.id)).toEqual([t1]);
      expect(byTheme.items[0].themes.map((t) => t.slug)).toEqual(['priere']);
    });

    it('refuse un type inconnu', async () => {
      await api()
        .get('/api/v1/catalog/rankings')
        .query({ type: 'random' })
        .expect(400);
    });
  });

  describe('Tableau de bord', () => {
    it("affiche l'engagement hors équipe et le top 7 jours", async () => {
      const res = await api()
        .get(`/api/v1/organizations/${orgA.id}/dashboard`)
        .query({ days: 7 })
        .set(bearer(pastorA))
        .expect(200);
      expect(res.body.engagement).toMatchObject({
        qualifiedListens: 4, // T1 : 3, T2 : 1 (l'équipe sur T3 exclue)
        uniqueListeners: 4,
        likes: 1,
        openedShares: 1,
      });
      expect(res.body.engagement.completionRate).toBe(0.5); // T1 en cours, T2 terminé
      expect(
        (res.body.topTeachings7d as { id: string }[]).map((t) => t.id),
      ).toEqual([t2, t1]);
    });
  });

  describe('Prédicateurs et abonnements', () => {
    it('liste les prédicateurs publics avec leurs églises', async () => {
      await api()
        .patch('/api/v1/auth/me')
        .set(bearer(pastorA))
        .send({ preacherTitle: 'Pasteur principal', bio: 'Serviteur de Dieu.' })
        .expect(200);
      const res = await api()
        .get('/api/v1/catalog/preachers')
        .query({ search: `jean kouassi${tag}` })
        .expect(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items[0]).toMatchObject({
        id: pastorAId,
        name: `Jean Kouassi${tag}`,
        title: 'Pasteur principal',
        bio: 'Serviteur de Dieu.',
        teachingCount: 3,
        followerCount: 0,
        followedByMe: false,
        churches: [{ id: orgA.id, verified: true }],
      });
      expect(res.body.items[0]).toHaveProperty('avatarUrl');

      // Le membre de l'équipe sans enseignement n'est pas public
      const byOrg = await api()
        .get('/api/v1/catalog/preachers')
        .query({ organizationId: orgA.id })
        .expect(200);
      expect((byOrg.body.items as { id: string }[]).map((p) => p.id)).toEqual([
        pastorAId,
      ]);
      await api().get(`/api/v1/catalog/preachers/${staffId}`).expect(404);
    });

    it('page Pasteur et présentation sur les cartes', async () => {
      const res = await api()
        .get(`/api/v1/catalog/preachers/${pastorAId}`)
        .expect(200);
      expect(res.body.teachings).toHaveLength(3);
      expect(res.body.series).toEqual([]);
      const teaching = await api()
        .get(`/api/v1/catalog/teachings/${t1}`)
        .expect(200);
      expect(teaching.body.preacher).toMatchObject({
        id: pastorAId,
        title: 'Pasteur principal',
        avatarUrl: null,
      });
    });

    it('suivre un prédicateur et un ministère', async () => {
      const follow = await api()
        .put(`/api/v1/me/follows/preachers/${pastorAId}`)
        .set(bearer(listener1))
        .expect(200);
      expect(follow.body).toEqual({
        preacherId: pastorAId,
        followedByMe: true,
        followerCount: 1,
      });
      await api()
        .put(`/api/v1/me/follows/preachers/${pastorAId}`)
        .set(bearer(listener1))
        .expect(200);
      const org = await api()
        .put(`/api/v1/me/follows/organizations/${orgA.id}`)
        .set(bearer(listener1))
        .expect(200);
      expect(org.body).toMatchObject({ followedByMe: true, followerCount: 1 });

      const page = await api()
        .get(`/api/v1/catalog/preachers/${pastorAId}`)
        .set(bearer(listener1))
        .expect(200);
      expect(page.body).toMatchObject({ followerCount: 1, followedByMe: true });
      const orgPage = await api()
        .get(`/api/v1/catalog/organizations/${orgA.slug}`)
        .set(bearer(listener1))
        .expect(200);
      expect(orgPage.body).toMatchObject({
        followerCount: 1,
        followedByMe: true,
      });
      expect(orgPage.body.preachers.map((p: { id: string }) => p.id)).toEqual([
        pastorAId,
      ]);

      const mine = await api()
        .get('/api/v1/me/follows')
        .set(bearer(listener1))
        .expect(200);
      expect(mine.body.preachers.map((p: { id: string }) => p.id)).toEqual([
        pastorAId,
      ]);
      expect(mine.body.organizations[0]).toMatchObject({
        id: orgA.id,
        followedAt: expect.any(String),
      });

      const unfollow = await api()
        .delete(`/api/v1/me/follows/preachers/${pastorAId}`)
        .set(bearer(listener1))
        .expect(200);
      expect(unfollow.body.followerCount).toBe(0);
      await api()
        .put(`/api/v1/me/follows/preachers/${staffId}`)
        .set(bearer(listener1))
        .expect(404);
    });

    it("l'administrateur modifie le titre d'un membre de son équipe", async () => {
      const res = await api()
        .patch(`/api/v1/organizations/${orgA.id}/preachers/${staffId}`)
        .set(bearer(pastorA))
        .send({ preacherTitle: 'Évangéliste', bio: '' })
        .expect(200);
      expect(res.body).toMatchObject({ title: 'Évangéliste', bio: null });
      await api()
        .patch(`/api/v1/organizations/${orgA.id}/preachers/${staffId}`)
        .set(bearer(staff))
        .send({ preacherTitle: 'Apôtre' })
        .expect(403);
      // Un fidèle hors de l'équipe ne peut pas être modifié
      await api()
        .patch(
          `/api/v1/organizations/${orgA.id}/preachers/${await me(listener1)}`,
        )
        .set(bearer(pastorA))
        .send({ preacherTitle: 'Apôtre' })
        .expect(404);
    });
  });

  describe('Thèmes', () => {
    let priere: string;

    it('liste les thèmes de départ avec leurs compteurs', async () => {
      const res = await api().get('/api/v1/catalog/themes').expect(200);
      const slugs = (res.body as { slug: string }[]).map((t) => t.slug);
      expect(slugs.slice(0, 3)).toEqual(['foi', 'priere', 'famille-couple']);
      expect(slugs).toContain('vie-chretienne');
      priere = (res.body as { id: string; slug: string }[]).find(
        (t) => t.slug === 'priere',
      )!.id;
      expect(res.body[0]).toHaveProperty('teachingCount');
    });

    it('rattache 3 thèmes au maximum et filtre le catalogue', async () => {
      const themes = await prisma.theme.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        take: 4,
      });
      await api()
        .patch(`/api/v1/teachings/${b1}`)
        .set(bearer(pastorB))
        .send({ themeIds: themes.map((t) => t.id) })
        .expect(400);
      const ok = await api()
        .patch(`/api/v1/teachings/${b1}`)
        .set(bearer(pastorB))
        .send({ themeIds: [priere, themes[0].id] })
        .expect(200);
      expect(ok.body.themes.map((t: { slug: string }) => t.slug)).toEqual([
        'foi',
        'priere',
      ]);

      const filtered = await api()
        .get('/api/v1/catalog/teachings')
        .query({ theme: 'priere', organizationId: orgB.id })
        .expect(200);
      expect((filtered.body.items as Teaching[]).map((t) => t.id)).toEqual([
        b1,
      ]);
      expect(filtered.body.items[0].themes).toHaveLength(2);

      // Retirer tous les thèmes
      const cleared = await api()
        .patch(`/api/v1/teachings/${b1}`)
        .set(bearer(pastorB))
        .send({ themeIds: [] })
        .expect(200);
      expect(cleared.body.themes).toEqual([]);
    });

    it('le Super Admin gère les thèmes', async () => {
      const slug = `test-${tag.toLowerCase()}`;
      await api()
        .post('/api/v1/admin/themes')
        .set(bearer(pastorA))
        .send({ slug, name: 'Test', iconKey: 'test' })
        .expect(403);
      const created = await api()
        .post('/api/v1/admin/themes')
        .set(bearer(superAdmin))
        .send({ slug, name: 'Thème test', iconKey: 'test', sortOrder: 999 })
        .expect(201);
      await api()
        .post('/api/v1/admin/themes')
        .set(bearer(superAdmin))
        .send({ slug, name: 'Doublon', iconKey: 'test' })
        .expect(409);
      await api()
        .patch(`/api/v1/admin/themes/${created.body.id}`)
        .set(bearer(superAdmin))
        .send({ isActive: false })
        .expect(200);
      const publicList = await api().get('/api/v1/catalog/themes').expect(200);
      expect(
        (publicList.body as { slug: string }[]).some((t) => t.slug === slug),
      ).toBe(false);
      // Un thème désactivé ne peut pas être rattaché
      await api()
        .patch(`/api/v1/teachings/${b2}`)
        .set(bearer(pastorB))
        .send({ themeIds: [created.body.id] })
        .expect(400);
      const all = await api()
        .get('/api/v1/admin/themes')
        .set(bearer(superAdmin))
        .expect(200);
      expect(
        (all.body as { slug: string }[]).some((t) => t.slug === slug),
      ).toBe(true);
      await api()
        .delete(`/api/v1/admin/themes/${created.body.id}`)
        .set(bearer(superAdmin))
        .expect(204);
    });
  });
});

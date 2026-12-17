import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

/**
 * Fiche d'un ministère (Super Admin) : indicateurs, branches, équipe, pasteurs, séries,
 * semences, et filtres de branche des prédications. L'équipe de l'église est exclue des
 * indicateurs d'engagement. La base de test garde ses données : suffixe unique par exécution.
 */
describe("Fiche d'un ministère — Super Admin (e2e)", () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = async (token: string) =>
    (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
      .id as string;

  const tag = `OD${Date.now()}`;
  let superAdmin: string;
  let pastor: string;
  let pastorId: string;
  let fanId: string;
  let reporterId: string;
  let org: { id: string; branchId: string };
  let branch2Id: string;
  let seriesId: string;
  let teachingId: string;
  let teaching2Id: string;
  const base = (id: string) => `/api/v1/admin/organizations/${id}`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    pastorId = await me(pastor);
    const fan = await loginWithOtp(app, randomCiPhone());
    fanId = await me(fan);
    reporterId = await me(await loginWithOtp(app, randomCiPhone()));
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(pastor))
      .send({ firstName: 'Paul', lastName: `Kouadio${tag}` })
      .expect(200);

    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère`, city: 'Abidjan' })
      .expect(201);
    org = { id: created.body.id, branchId: created.body.mainBranchId };
    const b2 = await api()
      .post(`/api/v1/organizations/${org.id}/branches`)
      .set(bearer(pastor))
      .send({
        name: `${tag} Bouaké`,
        city: 'Bouaké',
        address: 'Quartier Commerce',
      })
      .expect(201);
    branch2Id = b2.body.id;

    const series = await prisma.series.create({
      data: { branchId: org.branchId, title: `${tag} Série La foi` },
    });
    seriesId = series.id;
    const teach = async (title: string, branchId: string, sId?: string) => {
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
      return (
        await prisma.teaching.create({
          data: {
            branchId,
            preacherId: pastorId,
            createdById: pastorId,
            seriesId: sId,
            title: `${tag} ${title}`,
            bibleReferences: [],
            mediaId: media.id,
            status: 'PUBLISHED',
            publishedAt: new Date(Date.now() - 60_000),
          },
        })
      ).id;
    };
    teachingId = await teach('Marcher par la foi', org.branchId, seriesId);
    teaching2Id = await teach('La grâce', branch2Id);
    await prisma.teaching.create({
      data: {
        branchId: org.branchId,
        preacherId: pastorId,
        createdById: pastorId,
        title: `${tag} Brouillon`,
        bibleReferences: [],
      },
    });

    const today = new Date(new Date().toISOString().slice(0, 10));
    // Engagement d'un fidèle (compté) et du pasteur lui-même (équipe : exclu)
    for (const userId of [fanId, pastorId]) {
      await prisma.qualifiedListen.create({
        data: {
          teachingId,
          userId,
          listenerKey: `u:${userId}`,
          day: today,
          positionSec: 300,
        },
      });
      await prisma.like.create({ data: { userId, teachingId } });
      await prisma.share.create({
        data: { code: randomUUID().slice(0, 12), teachingId, userId },
      });
      await prisma.teachingDownload.create({
        data: { teachingId, userId, downloaderKey: `u:${userId}` },
      });
    }
    await prisma.follow.create({
      data: { userId: fanId, organizationId: org.id },
    });
    await prisma.follow.create({
      data: { userId: fanId, branchId: branch2Id },
    });
    await prisma.follow.create({
      data: { userId: fanId, preacherId: pastorId },
    });
    const comment = await prisma.comment.create({
      data: { teachingId, userId: fanId, body: `${tag} Amen !` },
    });
    await prisma.commentReport.create({
      data: { userId: reporterId, commentId: comment.id, reason: 'SPAM' },
    });
    await prisma.comment.create({
      data: {
        teachingId: teaching2Id,
        userId: fanId,
        body: `${tag} masqué`,
        status: 'HIDDEN',
      },
    });
    const ci = await prisma.country.findUniqueOrThrow({
      where: { iso2: 'CI' },
    });
    for (const [status, amount] of [
      ['SUCCEEDED', 5000],
      ['SUCCEEDED', 2500],
      ['FAILED', 1000],
    ] as const) {
      await prisma.payment.create({
        data: {
          reference: `${tag}-${randomUUID()}`,
          type: 'SEED',
          status,
          amount,
          currencyCode: ci.currencyCode,
          countryId: ci.id,
          branchId: org.branchId,
          payerId: fanId,
          teachingId,
          paidAt: status === 'SUCCEEDED' ? new Date() : null,
        },
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuse les routes de la fiche à un autre compte (403) et sans connexion (401)', async () => {
    for (const path of [
      'overview',
      'branches',
      'team',
      'preachers',
      'series',
      'finances',
    ]) {
      await api()
        .get(`${base(org.id)}/${path}`)
        .set(bearer(pastor))
        .expect(403);
      await api()
        .get(`${base(org.id)}/${path}`)
        .expect(401);
    }
  });

  it('répond 404 pour un ministère inconnu', async () => {
    await api()
      .get(`${base(randomUUID())}/overview`)
      .set(bearer(superAdmin))
      .expect(404);
  });

  it('indicateurs clés : enseignements, engagement hors équipe, abonnés, semences, modération, courbe', async () => {
    const res = await api()
      .get(`${base(org.id)}/overview`)
      .set(bearer(superAdmin))
      .expect(200);
    const o = res.body;
    expect(o.days).toBe(30);
    expect(o.currency.currencyCode).toBe('XOF');
    expect(o.teachings).toMatchObject({
      total: 3,
      published: 2,
      drafts: 1,
      audio: 2,
      publishedRecent: 2,
      publishedSeconds: 1200,
    });
    // Le pasteur (équipe) est exclu : 1 seul de chaque
    expect(o.engagement).toMatchObject({
      listens: 1,
      listensRecent: 1,
      listeners: 1,
      likes: 1,
      shares: 1,
      downloads: 1,
      comments: 2,
      reportedComments: 1,
      hiddenComments: 1,
      pendingReports: 1,
    });
    expect(o.structure).toMatchObject({
      branches: 2,
      activeBranches: 2,
      series: 1,
      members: 1,
      admins: 1,
      preachers: 1,
      followers: 1,
      followersRecent: 1,
      organizationFollowers: 1,
      branchFollows: 1,
    });
    expect(o.seeds).toMatchObject({
      count: 2,
      amount: 7500,
      countRecent: 2,
      amountRecent: 7500,
    });
    expect(o.series).toHaveLength(30);
    const last = o.series[o.series.length - 1];
    expect(last).toMatchObject({ listens: 1, likes: 1 });
    expect(o.topTeachings[0]).toMatchObject({ id: teachingId, listens: 1 });
    expect(o.recentTeachings.length).toBe(3);
  });

  it("branches : église mère d'abord, responsables et chiffres par branche", async () => {
    const res = await api()
      .get(`${base(org.id)}/branches`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(res.body.total).toBe(2);
    const [main, b2] = res.body.items;
    expect(main).toMatchObject({
      id: org.branchId,
      isMain: true,
      city: 'Abidjan',
      published: 1,
      teachings: 2,
      series: 1,
      members: 1,
      listens: 1,
      seedsCount: 2,
      seedsAmount: 7500,
    });
    expect(main.managers[0]).toMatchObject({ id: pastorId, role: 'ORG_ADMIN' });
    expect(b2).toMatchObject({
      id: branch2Id,
      isMain: false,
      parentName: main.name,
      address: 'Quartier Commerce',
      followers: 1,
      published: 1,
    });
  });

  it('équipe : membres et rôles, recherche et filtre par rôle', async () => {
    const res = await api()
      .get(`${base(org.id)}/team`)
      .query({ search: `Kouadio${tag}` })
      .set(bearer(superAdmin))
      .expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      id: pastorId,
      name: `Paul Kouadio${tag}`,
    });
    expect(
      res.body.items[0].roles.map((r: { role: string }) => r.role),
    ).toContain('ORG_ADMIN');
    const treasurers = await api()
      .get(`${base(org.id)}/team`)
      .query({ role: 'TREASURER' })
      .set(bearer(superAdmin))
      .expect(200);
    expect(treasurers.body.total).toBe(0);
    await api()
      .get(`${base(org.id)}/team`)
      .query({ role: 'PAPE' })
      .set(bearer(superAdmin))
      .expect(400);
  });

  it('pasteurs : enseignements, écoutes hors équipe, abonnés', async () => {
    const res = await api()
      .get(`${base(org.id)}/preachers`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      id: pastorId,
      teachings: 3,
      published: 2,
      listens: 1,
      followers: 1,
    });
  });

  it('séries : épisodes, publiés et écoutes', async () => {
    const res = await api()
      .get(`${base(org.id)}/series`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      id: seriesId,
      episodes: 1,
      published: 1,
      listens: 1,
      branch: { id: org.branchId, isMain: true },
    });
  });

  it('semences : synthèse par statut et liste paginée filtrable', async () => {
    const res = await api()
      .get(`${base(org.id)}/finances`)
      .query({ limit: 2 })
      .set(bearer(superAdmin))
      .expect(200);
    // Sans type demandé : semences, achats et billets (type renvoyé : null)
    expect(res.body.type).toBeNull();
    expect(res.body.total).toBe(3);
    expect(res.body.items).toHaveLength(2);
    const ok = res.body.summary.byStatus.find(
      (s: { status: string }) => s.status === 'SUCCEEDED',
    );
    expect(ok).toMatchObject({ count: 2, amount: 7500 });
    expect(res.body.items[0].payer).toMatchObject({ id: fanId });
    const failed = await api()
      .get(`${base(org.id)}/finances`)
      .query({ status: 'FAILED' })
      .set(bearer(superAdmin))
      .expect(200);
    expect(failed.body.total).toBe(1);
    expect(failed.body.items[0].amount).toBe(1000);
  });

  it('prédications : filtre par branche et par série, partages et téléchargements hors équipe', async () => {
    const res = await api()
      .get('/api/v1/admin/teachings')
      .query({
        organizationId: org.id,
        branchId: org.branchId,
        status: 'PUBLISHED',
      })
      .set(bearer(superAdmin))
      .expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({ id: teachingId });
    expect(res.body.items[0].counts).toMatchObject({ shares: 1, downloads: 1 });
    const bySeries = await api()
      .get('/api/v1/admin/teachings')
      .query({ seriesId })
      .set(bearer(superAdmin))
      .expect(200);
    expect(bySeries.body.items.map((t: { id: string }) => t.id)).toEqual([
      teachingId,
    ]);
  });
});

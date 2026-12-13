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

/** Reprise de lecture et historique « Récents » du fidèle connecté. */
describe('Mon écoute : avancement et historique (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const tag = `Ecoute${Date.now()}`;
  let listener: string;
  let other: string;
  const ids: string[] = [];
  let draftId: string;
  let archivedId: string;

  type HistoryItem = {
    id: string;
    title: string;
    mediaKind: string;
    durationSec: number;
    branch: { organization: { name: string; acronym: string | null } };
    progress: {
      positionSec: number;
      durationSec: number;
      completed: boolean;
      updatedAt: string;
    };
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const superAdmin = await loginSuperAdmin(app);
    const pastor = await loginWithOtp(app, randomCiPhone());
    listener = await loginWithOtp(app, randomCiPhone());
    other = await loginWithOtp(app, randomCiPhone());
    const pastorId = (await api().get('/api/v1/auth/me').set(bearer(pastor)))
      .body.id as string;

    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const branchId = (
      await api()
        .get(`/api/v1/organizations/${org.body.id}`)
        .set(bearer(pastor))
    ).body.mainBranchId as string;

    const create = async (i: number) => {
      const media = await prisma.mediaFile.create({
        data: {
          organizationId: org.body.id,
          kind: 'AUDIO',
          originalPath: `test/${tag}/${i}.mp3`,
          streamPath: `test/${tag}/${i}.m4a`,
          mimeType: 'audio/mpeg',
          sizeBytes: 1000,
          durationSec: 600,
          status: 'READY',
        },
      });
      const t = await prisma.teaching.create({
        data: {
          branchId,
          preacherId: pastorId,
          createdById: pastorId,
          title: `${tag} Message ${i}`,
          bibleReferences: [],
          mediaId: media.id,
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - 60_000),
        },
      });
      return t.id;
    };
    for (let i = 0; i < 4; i++) ids.push(await create(i));
    draftId = await create(10);
    archivedId = await create(11);
  });

  afterAll(async () => {
    await app.close();
  });

  const save = (
    token: string,
    id: string,
    body: Record<string, unknown>,
    status = 200,
  ) =>
    api()
      .put(`/api/v1/me/progress/${id}`)
      .set(bearer(token))
      .send(body)
      .expect(status);

  const history = async (token: string, query: Record<string, number> = {}) =>
    (
      await api()
        .get('/api/v1/me/history')
        .query(query)
        .set(bearer(token))
        .expect(200)
    ).body as { items: HistoryItem[]; total: number };

  it('exige une connexion', async () => {
    await api()
      .put(`/api/v1/me/progress/${ids[0]}`)
      .send({ positionSec: 1 })
      .expect(401);
    await api().get('/api/v1/me/history').expect(401);
    await api().delete(`/api/v1/me/history/${ids[0]}`).expect(401);
    await api().delete('/api/v1/me/history').expect(401);
  });

  it('enregistre puis met à jour la position (upsert)', async () => {
    const first = await save(listener, ids[0], { positionSec: 120 });
    expect(first.body).toMatchObject({
      teachingId: ids[0],
      positionSec: 120,
      durationSec: 600, // durée du média, faute de durée envoyée
      completed: false,
    });
    const second = await save(listener, ids[0], {
      positionSec: 300,
      durationSec: 600,
    });
    expect(second.body.positionSec).toBe(300);
    expect(
      await prisma.playbackProgress.count({ where: { teachingId: ids[0] } }),
    ).toBe(1);
  });

  it('déduit la fin d’écoute (95 % ou moins de 5 s restantes)', async () => {
    const res = await save(listener, ids[1], {
      positionSec: 580,
      durationSec: 600,
    });
    expect(res.body.completed).toBe(true);
    const explicit = await save(listener, ids[1], {
      positionSec: 10,
      durationSec: 600,
      completed: false,
    });
    expect(explicit.body.completed).toBe(false);
  });

  it('ignore une position plus ancienne que celle enregistrée', async () => {
    const recent = new Date().toISOString();
    await save(listener, ids[2], { positionSec: 400, updatedAt: recent });
    const stale = await save(listener, ids[2], {
      positionSec: 50,
      updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect(stale.body.positionSec).toBe(400);
    // Une date future est ramenée à maintenant
    const future = await save(listener, ids[2], {
      positionSec: 410,
      updatedAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(new Date(future.body.updatedAt).getTime()).toBeLessThanOrEqual(
      Date.now() + 1000,
    );
  });

  it('refuse un enseignement inconnu ou des valeurs invalides', async () => {
    await save(
      listener,
      '00000000-0000-4000-8000-000000000000',
      { positionSec: 1 },
      404,
    );
    await save(listener, ids[0], { positionSec: -1 }, 400);
    await save(listener, ids[0], { positionSec: 1, updatedAt: 'hier' }, 400);
  });

  it('renvoie l’historique du plus récent au plus ancien, paginé', async () => {
    await save(listener, ids[3], { positionSec: 30 });
    const all = await history(listener);
    expect(all.items.map((i) => i.id)).toEqual([
      ids[3],
      ids[2],
      ids[1],
      ids[0],
    ]);
    expect(all.total).toBe(4);
    const top = all.items[0];
    expect(top.title).toBe(`${tag} Message 3`);
    expect(top.mediaKind).toBe('AUDIO');
    expect(top.durationSec).toBe(600);
    expect(top.branch.organization.name).toBe(`${tag} Ministère`);
    expect(top).toHaveProperty('coverUrl');
    expect(top).not.toHaveProperty('streamUrl');
    expect(top.progress).toMatchObject({ positionSec: 30, completed: false });

    const p1 = await history(listener, { page: 1, limit: 3 });
    const p2 = await history(listener, { page: 2, limit: 3 });
    expect(p1.items).toHaveLength(3);
    expect(p2.items.map((i) => i.id)).toEqual([ids[0]]);
    expect(p2.total).toBe(4);

    // Chaque fidèle a son propre historique
    expect((await history(other)).total).toBe(0);
  });

  it('écarte les enseignements dépubliés ou archivés', async () => {
    await save(listener, draftId, { positionSec: 10 });
    await save(listener, archivedId, { positionSec: 10 });
    expect((await history(listener)).total).toBe(6);
    await prisma.teaching.update({
      where: { id: draftId },
      data: { status: 'DRAFT' },
    });
    await prisma.teaching.update({
      where: { id: archivedId },
      data: { status: 'ARCHIVED' },
    });
    const res = await history(listener);
    expect(res.total).toBe(4);
    expect(res.items.map((i) => i.id)).not.toContain(draftId);
    expect(res.items.map((i) => i.id)).not.toContain(archivedId);
    // Plus de nouvelle position sur un enseignement retiré
    await save(listener, draftId, { positionSec: 20 }, 404);
  });

  it('retire un enseignement puis efface tout l’historique', async () => {
    await save(other, ids[0], { positionSec: 5 });
    await api()
      .delete(`/api/v1/me/history/${ids[3]}`)
      .set(bearer(listener))
      .expect(204);
    expect((await history(listener)).items.map((i) => i.id)).not.toContain(
      ids[3],
    );
    await api().delete('/api/v1/me/history').set(bearer(listener)).expect(204);
    expect((await history(listener)).total).toBe(0);
    // L'historique des autres fidèles n'est pas touché
    expect((await history(other)).total).toBe(1);
  });

  it('ne touche pas au comptage des écoutes (anonyme)', async () => {
    await api()
      .post(`/api/v1/catalog/teachings/${ids[0]}/listens`)
      .send({ secondsListened: 30 })
      .expect(204);
  });
});

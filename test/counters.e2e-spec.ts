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

type Counted = { id: string; shareCount: number; downloadCount: number };

/**
 * Compteurs affichés sous le lecteur : partages créés (shareCount) et téléchargements hors
 * ligne (downloadCount), en liste et en détail ; dédoublonnage par personne et exclusion de
 * l'équipe de l'église qui publie.
 */
describe('Compteurs publics : partages et téléchargements (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const tag = `Cnt${Date.now()}`;
  let pastor: string;
  let staff: string;
  let listener: string;
  let org: { id: string; branchId: string };
  let t1: string;
  let t2: string;
  let draft: string;

  const createTeaching = async (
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

  /** Compteurs d'un enseignement, vérifiés identiques en liste et en détail. */
  const countsOf = async (id: string) => {
    const detail = (
      await api().get(`/api/v1/catalog/teachings/${id}`).expect(200)
    ).body as Counted;
    const list = await api()
      .get('/api/v1/catalog/teachings')
      .query({ organizationId: org.id, limit: 50 })
      .expect(200);
    const row = (list.body.items as Counted[]).find((t) => t.id === id);
    expect(row).toBeDefined();
    expect(row!.shareCount).toBe(detail.shareCount);
    expect(row!.downloadCount).toBe(detail.downloadCount);
    return { shares: detail.shareCount, downloads: detail.downloadCount };
  };

  const download = (
    id: string,
    body: { deviceId?: string },
    token?: string,
  ) => {
    const req = api().post(`/api/v1/catalog/teachings/${id}/downloads`);
    if (token) req.set(bearer(token));
    return req.send(body);
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    staff = await loginWithOtp(app, randomCiPhone());
    listener = await loginWithOtp(app, randomCiPhone());
    const meId = async (token: string) =>
      (await api().get('/api/v1/auth/me').set(bearer(token)).expect(200)).body
        .id as string;
    const pastorId = await meId(pastor);
    const staffId = await meId(staff);

    const created = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Ministère` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${created.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    const detail = await api()
      .get(`/api/v1/organizations/${created.body.id}`)
      .set(bearer(pastor))
      .expect(200);
    org = {
      id: created.body.id as string,
      branchId: detail.body.mainBranchId as string,
    };
    await prisma.branchRole.create({
      data: { userId: staffId, branchId: org.branchId, role: 'PREACHER' },
    });
    t1 = await createTeaching(pastorId, 'T1');
    t2 = await createTeaching(pastorId, 'T2');
    draft = await createTeaching(pastorId, 'Brouillon', 'DRAFT');
  });

  afterAll(async () => {
    await app.close();
  });

  it('expose shareCount et downloadCount à 0 par défaut', async () => {
    expect(await countsOf(t1)).toEqual({ shares: 0, downloads: 0 });
  });

  it('shareCount : chaque lien créé compte, sauf ceux de l’équipe', async () => {
    await api()
      .post(`/api/v1/catalog/teachings/${t1}/shares`)
      .set(bearer(listener))
      .send({ channel: 'whatsapp' })
      .expect(201);
    await api()
      .post(`/api/v1/catalog/teachings/${t1}/shares`)
      .send({ deviceId: `dev-share-${tag}` })
      .expect(201);
    // Le pasteur qui publie et un membre de l'équipe : non comptés
    await api()
      .post(`/api/v1/catalog/teachings/${t1}/shares`)
      .set(bearer(pastor))
      .send({})
      .expect(201);
    await api()
      .post(`/api/v1/catalog/teachings/${t1}/shares`)
      .set(bearer(staff))
      .send({})
      .expect(201);
    expect((await countsOf(t1)).shares).toBe(2);
    expect((await countsOf(t2)).shares).toBe(0);
  });

  it('downloadCount : une fois par personne (compte, sinon appareil)', async () => {
    const first = await download(t1, { deviceId: `dev-a-${tag}` }).expect(200);
    expect(first.body).toEqual({ counted: true, downloadCount: 1 });
    // Même appareil : dédoublonné
    const again = await download(t1, { deviceId: `dev-a-${tag}` }).expect(200);
    expect(again.body).toEqual({ counted: false, downloadCount: 1 });
    // Fidèle connecté (deux appareils différents) : compté une seule fois
    await download(t1, { deviceId: `dev-b-${tag}` }, listener).expect(200);
    const sameUser = await download(
      t1,
      { deviceId: `dev-c-${tag}` },
      listener,
    ).expect(200);
    expect(sameUser.body).toEqual({ counted: false, downloadCount: 2 });
    expect(await countsOf(t1)).toEqual({ shares: 2, downloads: 2 });
    expect((await countsOf(t2)).downloads).toBe(0);
  });

  it("enregistre l'équipe de l'église sans la compter", async () => {
    const res = await download(t2, {}, staff).expect(200);
    expect(res.body).toEqual({ counted: true, downloadCount: 0 });
    await download(t2, {}, pastor).expect(200);
    expect(
      await prisma.teachingDownload.count({ where: { teachingId: t2 } }),
    ).toBe(2);
    expect((await countsOf(t2)).downloads).toBe(0);
  });

  it('refuse un enseignement non publié ou un deviceId invalide', async () => {
    await download(draft, { deviceId: `dev-a-${tag}` }).expect(404);
    await download(t1, { deviceId: 'x' }).expect(400);
  });

  it('limite les signalements (20 par minute et par adresse)', async () => {
    const ip = '203.0.113.42';
    for (let i = 0; i < 20; i++) {
      await api()
        .post(`/api/v1/catalog/teachings/${t2}/downloads`)
        .set('X-Forwarded-For', ip)
        .send({ deviceId: `dev-burst-${tag}-${i}` })
        .expect(200);
    }
    await api()
      .post(`/api/v1/catalog/teachings/${t2}/downloads`)
      .set('X-Forwarded-For', ip)
      .send({ deviceId: `dev-burst-${tag}-x` })
      .expect(429);
    expect((await countsOf(t2)).downloads).toBe(20);
  });
});

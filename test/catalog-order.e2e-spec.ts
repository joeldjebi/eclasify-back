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

/**
 * Ordre aléatoire du catalogue : une graine (seed) donne un ordre stable,
 * la pagination ne crée ni doublon ni oubli ; sans graine, l'ordre habituel est gardé.
 */
describe('Catalogue : ordre aléatoire stable (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const tag = `Ordre${Date.now()}`;
  const orgIds: string[] = [];
  let firstOrgId: string;
  let firstSlug: string;
  const COUNT = 7;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const superAdmin = await loginSuperAdmin(app);
    const pastor = await loginWithOtp(app, randomCiPhone());
    const pastorId = (await api().get('/api/v1/auth/me').set(bearer(pastor)))
      .body.id as string;

    for (let i = 0; i < COUNT; i++) {
      const org = await api()
        .post('/api/v1/organizations')
        .set(bearer(pastor))
        .send({ country: 'CI', name: `${tag} Ministère ${i}` })
        .expect(201);
      await api()
        .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      orgIds.push(org.body.id);
      if (i === 0) {
        firstOrgId = org.body.id;
        firstSlug = org.body.slug;
      }
    }

    // Enseignements publiés du premier ministère, créés directement en base
    const mainBranchId = (
      await api().get(`/api/v1/organizations/${firstOrgId}`).set(bearer(pastor))
    ).body.mainBranchId as string;
    const series = await prisma.series.create({
      data: { branchId: mainBranchId, title: `${tag} Série` },
    });
    for (let i = 0; i < COUNT; i++) {
      const media = await prisma.mediaFile.create({
        data: {
          organizationId: firstOrgId,
          kind: 'AUDIO',
          originalPath: `test/${tag}/${i}.mp3`,
          streamPath: `test/${tag}/${i}.m4a`,
          mimeType: 'audio/mpeg',
          sizeBytes: 1000,
          durationSec: 60,
          status: 'READY',
        },
      });
      await prisma.teaching.create({
        data: {
          branchId: mainBranchId,
          preacherId: pastorId,
          createdById: pastorId,
          seriesId: i < 3 ? series.id : null,
          title: `${tag} Message ${i}`,
          bibleReferences: [],
          mediaId: media.id,
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - (i + 1) * 60_000),
        },
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  /** Toutes les pages d'une liste, de 3 éléments chacune. */
  const allPages = async (path: string, query: Record<string, string>) => {
    const ids: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const res = await api()
        .get(path)
        .query({ ...query, page, limit: 3 })
        .expect(200);
      expect(res.body.total).toBe(COUNT);
      ids.push(...(res.body.items as { id: string }[]).map((i) => i.id));
    }
    return ids;
  };

  it('mélange les ministères de façon stable, sans doublon entre les pages', async () => {
    const path = '/api/v1/catalog/organizations';
    const a = await allPages(path, { search: tag, seed: 'graine-a' });
    const again = await allPages(path, { search: tag, seed: 'graine-a' });
    expect(a).toEqual(again);
    expect(new Set(a).size).toBe(COUNT);
    expect([...a].sort()).toEqual([...orgIds].sort());

    // Plusieurs graines : au moins un ordre différent
    const orders = await Promise.all(
      ['b', 'c', 'd', 'e'].map((s) => allPages(path, { search: tag, seed: s })),
    );
    expect(orders.some((o) => o.join() !== a.join())).toBe(true);

    // Sans graine : ordre alphabétique
    const plain = await allPages(path, { search: tag });
    const res = await api()
      .get(path)
      .query({ search: tag, limit: 20 })
      .expect(200);
    const names = (res.body.items as { name: string }[]).map((o) => o.name);
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
    expect(plain).toHaveLength(COUNT);
  });

  it('mélange les enseignements de façon stable', async () => {
    const path = '/api/v1/catalog/teachings';
    const a = await allPages(path, { organizationId: firstOrgId, seed: 'x1' });
    expect(a).toEqual(
      await allPages(path, { organizationId: firstOrgId, seed: 'x1' }),
    );
    expect(new Set(a).size).toBe(COUNT);
    const orders = await Promise.all(
      ['x2', 'x3', 'x4', 'x5'].map((s) =>
        allPages(path, { organizationId: firstOrgId, seed: s }),
      ),
    );
    expect(orders.some((o) => o.join() !== a.join())).toBe(true);

    // Sans graine : les plus récents d'abord
    const recent = await api()
      .get(path)
      .query({ organizationId: firstOrgId, limit: 20 })
      .expect(200);
    const dates = (recent.body.items as { publishedAt: string }[]).map(
      (t) => t.publishedAt,
    );
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('garde les épisodes d’une série dans l’ordre, même avec une graine', async () => {
    const detail = await api()
      .get(`/api/v1/catalog/organizations/${firstSlug}`)
      .query({ seed: 'z' })
      .expect(200);
    const seriesId = detail.body.series[0].id as string;
    const withSeed = await api()
      .get('/api/v1/catalog/teachings')
      .query({ seriesId, seed: 'z' })
      .expect(200);
    const without = await api()
      .get('/api/v1/catalog/teachings')
      .query({ seriesId })
      .expect(200);
    expect(withSeed.body.items.map((t: { id: string }) => t.id)).toEqual(
      without.body.items.map((t: { id: string }) => t.id),
    );
  });

  it('ne mélange pas les résultats de recherche (pertinence conservée)', async () => {
    const path = '/api/v1/catalog/teachings';
    const query = { organizationId: firstOrgId, search: tag, limit: 20 };
    const plain = await api().get(path).query(query).expect(200);
    const seeded = await api()
      .get(path)
      .query({ ...query, seed: 'recherche' })
      .expect(200);
    expect(seeded.body.items.map((t: { id: string }) => t.id)).toEqual(
      plain.body.items.map((t: { id: string }) => t.id),
    );
  });

  it('accepte la graine sur « À la une » et sur la page d’un pasteur', async () => {
    await api()
      .get('/api/v1/catalog/featured')
      .query({ seed: 'a1' })
      .expect(200);
    await api()
      .get('/api/v1/catalog/featured')
      .query({ seed: 'a b' })
      .expect(400);
    const pastors = await api()
      .get('/api/v1/catalog/preachers')
      .query({ limit: 1 })
      .expect(200);
    const id = pastors.body.items[0]?.id as string | undefined;
    if (id) {
      await api()
        .get(`/api/v1/catalog/preachers/${id}`)
        .query({ seed: 'a1' })
        .expect(200);
    }
  });

  it('refuse une graine invalide', async () => {
    await api()
      .get('/api/v1/catalog/organizations')
      .query({ seed: 'pas de espaces !' })
      .expect(400);
  });
});

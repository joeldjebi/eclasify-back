import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { NEED_ICON_KEYS } from '../src/testimonies/need-icons';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

type AdminNeed = {
  id: string;
  slug: string;
  label: string;
  labelEn: string | null;
  shortLabel: string;
  shortLabelEn: string | null;
  iconKey: string;
  themeId: string;
  sortOrder: number;
  isActive: boolean;
  theme: { id: string; slug: string; name: string; isActive: boolean };
  teachingCount: number;
};
type PublicNeed = {
  slug: string;
  label: string;
  shortLabel: string;
  icon: string;
  themeSlug: string;
  themeName: string;
};

/**
 * Console Super Admin : besoins « Pour ce que vous vivez » (/admin/needs).
 * Base de test sans reset : thème et besoins propres au test (suffixe unique), tous supprimés
 * à la fin, avec les lignes du journal d'audit et l'utilisateur créés par le test.
 */
describe('Super Admin — besoins (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `besoin${Date.now()}`;
  const startedAt = new Date();

  let superAdmin: string;
  let superAdminId: string;
  let believer: string;
  let believerId: string;
  let themeId: string;
  const needIds: string[] = [];

  const publicNeeds = async (lang: 'fr' | 'en') =>
    (
      (await api().get('/api/v1/catalog/needs').query({ lang }).expect(200))
        .body as { items: PublicNeed[] }
    ).items;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    superAdminId = (
      await api().get('/api/v1/auth/me').set(bearer(superAdmin)).expect(200)
    ).body.id as string;
    believer = await loginWithOtp(app, randomCiPhone());
    believerId = (
      await api().get('/api/v1/auth/me').set(bearer(believer)).expect(200)
    ).body.id as string;
    const theme = await prisma.theme.create({
      data: {
        slug: tag,
        name: `Thème ${tag}`,
        nameEn: `Theme ${tag}`,
        iconKey: 'grief',
        sortOrder: 99_999,
      },
    });
    themeId = theme.id;
  });

  afterAll(async () => {
    await prisma.lifeNeed.deleteMany({
      where: { OR: [{ id: { in: needIds } }, { themeId }] },
    });
    await prisma.theme.deleteMany({ where: { id: themeId } });
    await prisma.auditLog.deleteMany({
      where: {
        actorId: superAdminId,
        action: { startsWith: 'need.' },
        createdAt: { gte: startedAt },
      },
    });
    await prisma.user.deleteMany({ where: { id: believerId } }).catch(() => {
      // l'utilisateur garde des données liées : il reste (comme dans les autres tests)
    });
    await app.close();
  });

  const create = async (body: Record<string, unknown>, status = 201) => {
    const res = await api()
      .post('/api/v1/admin/needs')
      .set(bearer(superAdmin))
      .send(body)
      .expect(status);
    if (status === 201) needIds.push((res.body as AdminNeed).id);
    return res.body as AdminNeed;
  };

  it('création : slug tiré du libellé court, unique, thème lié et traductions', async () => {
    const first = await create({
      shortLabel: `Solitude ${tag}`,
      shortLabelEn: `Loneliness ${tag}`,
      label: 'Je me sens seul',
      labelEn: 'I feel alone',
      iconKey: 'home',
      themeId,
    });
    expect(first).toMatchObject({
      slug: `solitude-${tag}`,
      shortLabelEn: `Loneliness ${tag}`,
      labelEn: 'I feel alone',
      iconKey: 'home',
      isActive: true,
      theme: { id: themeId, slug: tag, name: `Thème ${tag}` },
      teachingCount: 0,
    });

    // Même libellé court : suffixe -2 ; traduction vide : null (« À traduire »)
    const second = await create({
      shortLabel: `Solitude ${tag}`,
      shortLabelEn: '  ',
      label: 'Je suis isolé',
      iconKey: 'sun',
      themeId,
    });
    expect(second.slug).toBe(`solitude-${tag}-2`);
    expect(second.shortLabelEn).toBeNull();
    expect(second.labelEn).toBeNull();
    expect(second.sortOrder).toBeGreaterThan(first.sortOrder);

    // Slug imposé déjà pris : 409
    await create(
      {
        slug: first.slug,
        shortLabel: 'Autre',
        label: 'Autre besoin',
        iconKey: 'book',
        themeId,
      },
      409,
    );

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'need.create', entityId: first.id },
    });
    expect(audit?.actorId).toBe(superAdminId);
  });

  it('validation : icône inconnue, thème inexistant, libellé vide', async () => {
    const base = { shortLabel: 'Test', label: 'Un besoin', themeId };
    await create({ ...base, iconKey: 'fusee' }, 400);
    await create({ ...base, iconKey: 'home', themeId: 'pas-un-uuid' }, 400);
    await create(
      {
        ...base,
        iconKey: 'home',
        themeId: '00000000-0000-4000-8000-000000000000',
      },
      400,
    );
    await create({ ...base, iconKey: 'home', shortLabel: ' ' }, 400);
    const icons = await api()
      .get('/api/v1/admin/needs/icons')
      .set(bearer(superAdmin))
      .expect(200);
    expect(icons.body).toEqual([...NEED_ICON_KEYS]);
  });

  it('liste admin : tous les besoins avec FR, EN, thème et teachingCount', async () => {
    const res = await api()
      .get('/api/v1/admin/needs')
      .set(bearer(superAdmin))
      .expect(200);
    const list = res.body as AdminNeed[];
    const mine = list.filter((n) => needIds.includes(n.id));
    expect(mine).toHaveLength(2);
    expect(mine[0]).toHaveProperty('shortLabelEn');
    expect(mine[0].theme).toMatchObject({ id: themeId, isActive: true });
    const orders = list.map((n) => n.sortOrder);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it('un besoin créé par la console apparaît traduit dans /catalog/needs?lang=en', async () => {
    const en = await publicNeeds('en');
    const fr = await publicNeeds('fr');
    expect(en.find((n) => n.slug === `solitude-${tag}`)).toMatchObject({
      shortLabel: `Loneliness ${tag}`,
      label: 'I feel alone',
      icon: 'home',
      themeSlug: tag,
      themeName: `Theme ${tag}`,
    });
    expect(fr.find((n) => n.slug === `solitude-${tag}`)).toMatchObject({
      shortLabel: `Solitude ${tag}`,
      label: 'Je me sens seul',
    });
    // Sans traduction : repli sur le français
    expect(en.find((n) => n.slug === `solitude-${tag}-2`)?.label).toBe(
      'Je suis isolé',
    );
  });

  it('modification : libellés, icône, traduction effacée', async () => {
    const [id] = needIds;
    const res = await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .send({ label: 'Je me sens si seul', iconKey: 'family', labelEn: '' })
      .expect(200);
    expect(res.body).toMatchObject({
      label: 'Je me sens si seul',
      iconKey: 'family',
      labelEn: null,
      shortLabelEn: `Loneliness ${tag}`,
    });
    await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .send({ iconKey: 'rocket' })
      .expect(400);
    await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .send({ slug: `solitude-${tag}-2` })
      .expect(409);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'need.update', entityId: id },
    });
    expect(audit?.actorId).toBe(superAdminId);
  });

  it('ordre : PUT /admin/needs/order', async () => {
    const [a, b] = needIds;
    const res = await api()
      .put('/api/v1/admin/needs/order')
      .set(bearer(superAdmin))
      .send({ ids: [b, a] })
      .expect(200);
    const list = res.body as AdminNeed[];
    const posA = list.find((n) => n.id === a)!.sortOrder;
    const posB = list.find((n) => n.id === b)!.sortOrder;
    expect(posB).toBeLessThan(posA);
    const en = (await publicNeeds('en')).map((n) => n.slug);
    expect(en.indexOf(`solitude-${tag}-2`)).toBeLessThan(
      en.indexOf(`solitude-${tag}`),
    );
    await api()
      .put('/api/v1/admin/needs/order')
      .set(bearer(superAdmin))
      .send({ ids: [a, '00000000-0000-4000-8000-000000000000'] })
      .expect(400);
    await api()
      .put('/api/v1/admin/needs/order')
      .set(bearer(superAdmin))
      .send({ ids: [a, a] })
      .expect(400);
    expect(
      await prisma.auditLog.count({
        where: { action: 'need.reorder', createdAt: { gte: startedAt } },
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('désactivation : le besoin disparaît de /catalog/needs mais reste dans la console', async () => {
    const [id] = needIds;
    await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .send({ isActive: false })
      .expect(200);
    expect(
      (await publicNeeds('en')).some((n) => n.slug === `solitude-${tag}`),
    ).toBe(false);
    const list = (
      await api().get('/api/v1/admin/needs').set(bearer(superAdmin)).expect(200)
    ).body as AdminNeed[];
    expect(list.find((n) => n.id === id)?.isActive).toBe(false);
  });

  it('suppression : 204, puis 404 ; le thème reste', async () => {
    const id = needIds[1];
    await api()
      .delete(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .expect(204);
    await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(superAdmin))
      .send({ isActive: true })
      .expect(404);
    expect(await prisma.theme.count({ where: { id: themeId } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { action: 'need.delete', entityId: id },
      }),
    ).toBe(1);
  });

  it('refus pour un non-Super Admin (403) et sans connexion (401)', async () => {
    const [id] = needIds;
    const body = {
      shortLabel: 'Pirate',
      label: 'Non',
      iconKey: 'home',
      themeId,
    };
    await api().get('/api/v1/admin/needs').set(bearer(believer)).expect(403);
    await api()
      .post('/api/v1/admin/needs')
      .set(bearer(believer))
      .send(body)
      .expect(403);
    await api()
      .patch(`/api/v1/admin/needs/${id}`)
      .set(bearer(believer))
      .send({ isActive: true })
      .expect(403);
    await api()
      .put('/api/v1/admin/needs/order')
      .set(bearer(believer))
      .send({ ids: [id] })
      .expect(403);
    await api()
      .delete(`/api/v1/admin/needs/${id}`)
      .set(bearer(believer))
      .expect(403);
    await api().get('/api/v1/admin/needs').expect(401);
    expect(await prisma.lifeNeed.count({ where: { id } })).toBe(1);
  });
});

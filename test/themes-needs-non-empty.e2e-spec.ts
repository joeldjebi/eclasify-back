import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp } from './helpers';

type ThemeRow = { slug: string; teachingCount: number };
type NeedRow = { slug: string; themeSlug: string; teachingCount: number };

/**
 * `?nonEmpty=true` sur /catalog/themes (Explorer) et /catalog/needs (onglets « Pour ce que vous
 * vivez ») : seuls les thèmes et besoins qui ont au moins un enseignement publié et visible.
 * Données isolées (thèmes et besoins propres au test), toutes supprimées à la fin.
 */
describe('Thèmes et besoins non vides (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const tag = `nonvide${Date.now()}`;

  let userId: string;
  let orgId: string;
  let branchId: string;
  const themeIds: string[] = [];
  const needIds: string[] = [];
  const teachingIds: string[] = [];
  const mediaIds: string[] = [];
  let visible: string;

  const full = `${tag}-plein`;
  const empty = `${tag}-vide`;

  const createTeaching = async (
    title: string,
    themeId: string,
    extra: { status?: 'PUBLISHED' | 'DRAFT'; hiddenByAdmin?: boolean } = {},
  ) => {
    const media = await prisma.mediaFile.create({
      data: {
        organizationId: orgId,
        kind: 'AUDIO',
        originalPath: `test/${tag}/${title}.mp3`,
        streamPath: `test/${tag}/${title}.m4a`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 600,
        status: 'READY',
      },
    });
    mediaIds.push(media.id);
    const status = extra.status ?? 'PUBLISHED';
    const t = await prisma.teaching.create({
      data: {
        branchId,
        preacherId: userId,
        createdById: userId,
        title: `${tag} ${title}`,
        bibleReferences: [],
        mediaId: media.id,
        status,
        hiddenByAdmin: extra.hiddenByAdmin ?? false,
        publishedAt:
          status === 'PUBLISHED' ? new Date(Date.now() - 60_000) : null,
        themes: { create: { themeId } },
      },
    });
    teachingIds.push(t.id);
    return t.id;
  };

  const themes = async (query: Record<string, string> = {}) =>
    (await api().get('/api/v1/catalog/themes').query(query).expect(200))
      .body as ThemeRow[];
  const needs = async (query: Record<string, string> = {}) =>
    (
      (await api().get('/api/v1/catalog/needs').query(query).expect(200))
        .body as { items: NeedRow[] }
    ).items;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const country = await prisma.country.findFirstOrThrow({
      where: { iso2: 'CI' },
    });
    const user = await prisma.user.create({
      data: { firstName: 'Test', lastName: tag },
    });
    userId = user.id;
    const org = await prisma.organization.create({
      data: {
        countryId: country.id,
        name: `${tag} Ministère`,
        slug: tag,
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date(),
      },
    });
    orgId = org.id;
    branchId = (
      await prisma.branch.create({
        data: { organizationId: orgId, name: 'Église mère' },
      })
    ).id;
    for (const slug of [full, empty]) {
      const theme = await prisma.theme.create({
        data: { slug, name: slug, iconKey: 'test', sortOrder: 99_999 },
      });
      themeIds.push(theme.id);
      const need = await prisma.lifeNeed.create({
        data: {
          slug,
          label: `Besoin ${slug}`,
          shortLabel: slug,
          iconKey: 'test',
          themeId: theme.id,
          sortOrder: 99_999,
        },
      });
      needIds.push(need.id);
    }
    const [fullId, emptyId] = themeIds;
    visible = await createTeaching('Visible', fullId);
    // Le thème « vide » n'a que des enseignements invisibles : masqué et brouillon
    await createTeaching('Masqué', emptyId, { hiddenByAdmin: true });
    await createTeaching('Brouillon', emptyId, { status: 'DRAFT' });
  });

  afterAll(async () => {
    await prisma.teaching.deleteMany({ where: { id: { in: teachingIds } } });
    await prisma.mediaFile.deleteMany({ where: { id: { in: mediaIds } } });
    await prisma.lifeNeed.deleteMany({ where: { id: { in: needIds } } });
    await prisma.theme.deleteMany({ where: { id: { in: themeIds } } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
  });

  it('sans paramètre, tous les thèmes actifs (choix du back-office)', async () => {
    const list = await themes();
    expect(list.find((t) => t.slug === full)?.teachingCount).toBe(1);
    expect(list.find((t) => t.slug === empty)?.teachingCount).toBe(0);
  });

  it('nonEmpty=true : seulement les thèmes qui ont un enseignement visible', async () => {
    const list = await themes({ nonEmpty: 'true' });
    expect(list.some((t) => t.slug === full)).toBe(true);
    expect(list.some((t) => t.slug === empty)).toBe(false);
    for (const t of list) expect(t.teachingCount).toBeGreaterThan(0);
    // Même nombre que le catalogue filtré par thème
    const page = await api()
      .get('/api/v1/catalog/teachings')
      .query({ theme: full, limit: 10 })
      .expect(200);
    expect(page.body.total).toBe(1);
    expect(page.body.items[0].id).toBe(visible);
  });

  it('nonEmpty invalide : 400', async () => {
    await api()
      .get('/api/v1/catalog/themes')
      .query({ nonEmpty: 'peut-etre' })
      .expect(400);
    await api()
      .get('/api/v1/catalog/needs')
      .query({ nonEmpty: 'peut-etre' })
      .expect(400);
  });

  it('besoins : teachingCount, et nonEmpty=true retire les besoins sans enseignement', async () => {
    const all = await needs();
    expect(all.find((n) => n.slug === full)).toMatchObject({
      themeSlug: full,
      teachingCount: 1,
    });
    expect(all.find((n) => n.slug === empty)?.teachingCount).toBe(0);

    const nonEmpty = await needs({ nonEmpty: 'true' });
    expect(nonEmpty.some((n) => n.slug === full)).toBe(true);
    expect(nonEmpty.some((n) => n.slug === empty)).toBe(false);
    for (const n of nonEmpty) expect(n.teachingCount).toBeGreaterThan(0);
  });

  it('un enseignement masqué par le Super Admin ne compte plus', async () => {
    await prisma.teaching.update({
      where: { id: visible },
      data: { hiddenByAdmin: true },
    });
    try {
      expect(
        (await themes({ nonEmpty: 'true' })).some((t) => t.slug === full),
      ).toBe(false);
      expect(
        (await needs({ nonEmpty: 'true' })).some((n) => n.slug === full),
      ).toBe(false);
      expect((await themes()).find((t) => t.slug === full)?.teachingCount).toBe(
        0,
      );
    } finally {
      await prisma.teaching.update({
        where: { id: visible },
        data: { hiddenByAdmin: false },
      });
    }
  });
});

import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, loginWithOtp, randomCiPhone } from './helpers';

type ThemeRow = { slug: string; name: string; nameEn?: string };
type NeedRow = {
  slug: string;
  label: string;
  shortLabel: string;
  themeName: string;
};
type TeachingRow = {
  id: string;
  language: string;
  themes: { slug: string; name: string }[];
  series: { id: string; language: string } | null;
};

/**
 * V1 bilingue FR/EN : langue de la requête (?lang, Accept-Language, users.locale, fr),
 * données de référence traduites, langue des contenus (et son filtre), erreurs en anglais.
 * Données propres au test, toutes supprimées à la fin.
 */
describe('Langues FR/EN (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const tag = `i18n${Date.now()}`;
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const phone = randomCiPhone();
  let token: string;
  let userId: string;
  let userPhone: string;
  let orgId: string;
  let branchId: string;
  let countryId: string;
  const themeIds: string[] = [];
  const needIds: string[] = [];
  const mediaIds: string[] = [];
  let seriesEn: string;
  let teachingFr: string;
  let teachingEn: string;

  const translatedSlug = `${tag}-traduit`;
  const untranslatedSlug = `${tag}-sans-trad`;

  const createTeaching = async (
    title: string,
    language: string,
    themeId: string,
    seriesId?: string,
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
    const t = await prisma.teaching.create({
      data: {
        branchId,
        preacherId: userId,
        createdById: userId,
        title: `${tag} ${title}`,
        language,
        seriesId,
        bibleReferences: [],
        mediaId: media.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
        themes: { create: { themeId } },
      },
    });
    return t.id;
  };

  const themes = async (
    query: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) =>
    (
      await api()
        .get('/api/v1/catalog/themes')
        .query(query)
        .set(headers)
        .expect(200)
    ).body as ThemeRow[];
  const themeName = (list: ThemeRow[], slug: string) =>
    list.find((t) => t.slug === slug)?.name;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    token = await loginWithOtp(app, phone);
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    userId = (me.body as { id: string }).id;
    userPhone = (me.body as { phone: string }).phone;
    const ci = await prisma.country.findFirstOrThrow({ where: { iso2: 'CI' } });
    const org = await prisma.organization.create({
      data: {
        countryId: ci.id,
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
    await prisma.branchRole.create({
      data: { userId, branchId, role: 'ORG_ADMIN' },
    });

    const translated = await prisma.theme.create({
      data: {
        slug: translatedSlug,
        name: 'Deuil test',
        nameEn: 'Grief test',
        iconKey: 'test',
        sortOrder: 99_999,
      },
    });
    const untranslated = await prisma.theme.create({
      data: {
        slug: untranslatedSlug,
        name: 'Sans traduction',
        nameEn: null,
        iconKey: 'test',
        sortOrder: 99_999,
      },
    });
    themeIds.push(translated.id, untranslated.id);
    needIds.push(
      (
        await prisma.lifeNeed.create({
          data: {
            slug: translatedSlug,
            label: 'Je traverse un deuil (test)',
            labelEn: 'I’m grieving (test)',
            shortLabel: 'Deuil test',
            shortLabelEn: 'Grief test',
            iconKey: 'test',
            themeId: translated.id,
            sortOrder: 99_999,
          },
        })
      ).id,
      (
        await prisma.lifeNeed.create({
          data: {
            slug: untranslatedSlug,
            label: 'Besoin sans traduction',
            shortLabel: 'Sans trad',
            iconKey: 'test',
            themeId: untranslated.id,
            sortOrder: 99_999,
          },
        })
      ).id,
    );

    // Pays de test (code ISO réservé à un usage privé)
    countryId = (
      await prisma.country.create({
        data: {
          iso2: 'QZ',
          iso3: 'QZZ',
          name: 'Pays test',
          nameEn: 'Test country',
          phoneCode: '+999',
          phoneLength: 8,
          currencyCode: 'XOF',
          currencySymbol: 'FCFA',
          timezone: 'Africa/Abidjan',
          suggestedAmounts: [500],
          minAmount: 100,
          maxAmount: 1000,
          isActive: true,
        },
      })
    ).id;

    seriesEn = (
      await prisma.series.create({
        data: { branchId, title: `${tag} Series`, language: 'en' },
      })
    ).id;
    teachingFr = await createTeaching('Message FR', 'fr', translated.id);
    teachingEn = await createTeaching(
      'Message EN',
      'en',
      translated.id,
      seriesEn,
    );
  });

  afterAll(async () => {
    const teachings = await prisma.teaching.findMany({
      where: { branchId },
      select: { id: true },
    });
    const ids = teachings.map((t) => t.id);
    await prisma.teachingTheme.deleteMany({
      where: { teachingId: { in: ids } },
    });
    await prisma.teaching.deleteMany({ where: { id: { in: ids } } });
    await prisma.series.deleteMany({ where: { branchId } });
    await prisma.mediaFile.deleteMany({ where: { organizationId: orgId } });
    await prisma.lifeNeed.deleteMany({ where: { id: { in: needIds } } });
    await prisma.theme.deleteMany({ where: { id: { in: themeIds } } });
    await prisma.country.deleteMany({ where: { id: countryId } });
    await prisma.branchRole.deleteMany({ where: { branchId } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.auditLog.deleteMany({ where: { actorId: userId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.refreshToken.deleteMany({ where: { userId } });
    await prisma.otpCode.deleteMany({ where: { phone: userPhone } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
  });

  describe('langue de la requête', () => {
    it('français par défaut', async () => {
      const list = await themes();
      expect(themeName(list, translatedSlug)).toBe('Deuil test');
      // Les colonnes *En ne sont pas exposées sur les routes publiques
      expect(list[0]).not.toHaveProperty('nameEn');
    });

    it('?lang=en : mêmes champs, en anglais', async () => {
      const list = await themes({ lang: 'en' });
      expect(themeName(list, translatedSlug)).toBe('Grief test');
    });

    it('Accept-Language : en si la première langue prise en charge est l’anglais', async () => {
      expect(
        themeName(
          await themes({}, { 'Accept-Language': 'de-DE,en;q=0.8,fr;q=0.5' }),
          translatedSlug,
        ),
      ).toBe('Grief test');
      expect(
        themeName(
          await themes({}, { 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' }),
          translatedSlug,
        ),
      ).toBe('Deuil test');
    });

    it('?lang passe avant Accept-Language', async () => {
      expect(
        themeName(
          await themes({ lang: 'fr' }, { 'Accept-Language': 'en-US' }),
          translatedSlug,
        ),
      ).toBe('Deuil test');
    });

    it('traduction vide : repli sur le français', async () => {
      expect(themeName(await themes({ lang: 'en' }), untranslatedSlug)).toBe(
        'Sans traduction',
      );
    });

    it('besoins traduits (libellé, libellé court, thème), avec repli', async () => {
      const res = await api()
        .get('/api/v1/catalog/needs')
        .query({ lang: 'en' })
        .expect(200);
      const items = (res.body as { items: NeedRow[] }).items;
      expect(items.find((n) => n.slug === translatedSlug)).toMatchObject({
        label: 'I’m grieving (test)',
        shortLabel: 'Grief test',
        themeName: 'Grief test',
      });
      expect(items.find((n) => n.slug === untranslatedSlug)).toMatchObject({
        label: 'Besoin sans traduction',
        shortLabel: 'Sans trad',
      });
      // Besoins livrés par la migration : traduits
      expect(items.find((n) => n.slug === 'deuil')).toMatchObject({
        label: "I'm grieving",
        shortLabel: 'Grief',
      });
    });

    it('pays traduits', async () => {
      const en = await api()
        .get('/api/v1/countries/QZ')
        .set('Accept-Language', 'en')
        .expect(200);
      expect(en.body.name).toBe('Test country');
      expect(en.body).not.toHaveProperty('nameEn');
      const fr = await api().get('/api/v1/countries/QZ').expect(200);
      expect(fr.body.name).toBe('Pays test');
      const list = await api()
        .get('/api/v1/countries')
        .query({ lang: 'en' })
        .expect(200);
      expect(
        (list.body as { iso2: string; name: string }[]).find(
          (c) => c.iso2 === 'QZ',
        )?.name,
      ).toBe('Test country');
    });
  });

  describe('langue du fidèle (users.locale)', () => {
    it('GET /auth/me renvoie locale (null par défaut)', async () => {
      const res = await api()
        .get('/api/v1/auth/me')
        .set(bearer(token))
        .expect(200);
      expect(res.body.locale).toBeNull();
    });

    it('PATCH /auth/me { locale: en } puis la langue du compte s’applique', async () => {
      const res = await api()
        .patch('/api/v1/auth/me')
        .set(bearer(token))
        .send({ locale: 'en' })
        .expect(200);
      expect(res.body.locale).toBe('en');
      // Sans ?lang ni Accept-Language : langue du compte
      const list = await themes({}, bearer(token));
      expect(themeName(list, translatedSlug)).toBe('Grief test');
      // Accept-Language passe avant la langue du compte
      expect(
        themeName(
          await themes({}, { ...bearer(token), 'Accept-Language': 'fr' }),
          translatedSlug,
        ),
      ).toBe('Deuil test');
    });

    it('locale inconnue : 400 ; null : retour à la langue de l’appareil', async () => {
      await api()
        .patch('/api/v1/auth/me')
        .set(bearer(token))
        .send({ locale: 'de' })
        .expect(400);
      const res = await api()
        .patch('/api/v1/auth/me')
        .set(bearer(token))
        .send({ locale: null })
        .expect(200);
      expect(res.body.locale).toBeNull();
      expect(themeName(await themes({}, bearer(token)), translatedSlug)).toBe(
        'Deuil test',
      );
    });
  });

  describe('langue des contenus', () => {
    it('les enseignements et leur série renvoient language ; thèmes traduits', async () => {
      const res = await api()
        .get(`/api/v1/catalog/teachings/${teachingEn}`)
        .query({ lang: 'en' })
        .expect(200);
      const t = res.body as TeachingRow;
      expect(t.language).toBe('en');
      expect(t.series).toMatchObject({ id: seriesEn, language: 'en' });
      expect(t.themes[0]).toMatchObject({
        slug: translatedSlug,
        name: 'Grief test',
      });
      const fr = await api()
        .get(`/api/v1/catalog/teachings/${teachingFr}`)
        .expect(200);
      expect(fr.body.language).toBe('fr');
      expect(fr.body.themes[0].name).toBe('Deuil test');

      const series = await api()
        .get(`/api/v1/catalog/series/${seriesEn}`)
        .expect(200);
      expect(series.body.language).toBe('en');
      expect(series.body.teachings[0].language).toBe('en');
    });

    it('filtre ?language=en sur les listes', async () => {
      const en = await api()
        .get('/api/v1/catalog/teachings')
        .query({ organizationId: orgId, language: 'en' })
        .expect(200);
      expect((en.body.items as TeachingRow[]).map((t) => t.id)).toEqual([
        teachingEn,
      ]);
      const fr = await api()
        .get('/api/v1/catalog/teachings')
        .query({ organizationId: orgId, language: 'fr', lang: 'en' })
        .expect(200);
      expect((fr.body.items as TeachingRow[]).map((t) => t.id)).toEqual([
        teachingFr,
      ]);
      const all = await api()
        .get('/api/v1/catalog/teachings')
        .query({ organizationId: orgId })
        .expect(200);
      expect(all.body.total).toBe(2);
      await api()
        .get('/api/v1/catalog/rankings')
        .query({ language: 'en' })
        .expect(200);
    });

    it('back-office : langue de la série, héritée par un nouvel épisode, modifiable', async () => {
      const series = await api()
        .post(`/api/v1/branches/${branchId}/series`)
        .set(bearer(token))
        .send({ title: `${tag} Podcast`, language: 'en' })
        .expect(201);
      expect(series.body.language).toBe('en');
      const episode = await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(token))
        .send({ title: `${tag} Épisode`, seriesId: series.body.id })
        .expect(201);
      expect(episode.body.language).toBe('en');
      const standalone = await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(token))
        .send({ title: `${tag} Hors série` })
        .expect(201);
      expect(standalone.body.language).toBe('fr');
      const updated = await api()
        .patch(`/api/v1/teachings/${standalone.body.id}`)
        .set(bearer(token))
        .send({ language: 'en' })
        .expect(200);
      expect(updated.body.language).toBe('en');
      await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(token))
        .send({ title: `${tag} Mauvaise langue`, language: 'de' })
        .expect(400);
    });
  });

  describe('charte et raisons des témoignages', () => {
    type Reason = { code: string; label: string };

    it('charte et raisons en anglais avec ?lang=en, en français par défaut', async () => {
      const en = await api()
        .get('/api/v1/testimonies/charter')
        .query({ lang: 'en' })
        .expect(200);
      expect(en.body.text).toMatch(/^Thank you for sharing/);
      expect(
        (en.body.reasons as Reason[]).find((r) => r.code === 'CONSOLED')?.label,
      ).toBe('It comforted me');
      const fr = await api().get('/api/v1/testimonies/charter').expect(200);
      expect(fr.body.text).toMatch(/^Merci de partager/);
      expect(
        (fr.body.reasons as Reason[]).find((r) => r.code === 'CONSOLED')?.label,
      ).toBe("M'a consolé");
    });

    it('GET /testimonies/reasons suit Accept-Language', async () => {
      const res = await api()
        .get('/api/v1/testimonies/reasons')
        .set('Accept-Language', 'en-US,en;q=0.9')
        .expect(200);
      const items = res.body.items as Reason[];
      expect(items.map((r) => r.code)).toEqual([
        'CONSOLED',
        'STRENGTHENED',
        'FREED',
        'MOVED_FORWARD',
        'ANSWERED',
      ]);
      expect(items.find((r) => r.code === 'ANSWERED')?.label).toBe(
        'It answered my question',
      );
    });
  });

  describe('messages d’erreur', () => {
    it('404 en anglais avec ?lang=en, en français par défaut', async () => {
      const en = await api()
        .get(`/api/v1/catalog/teachings/${randomUUID()}`)
        .query({ lang: 'en' })
        .expect(404);
      expect(en.body.message).toBe(
        'This message is no longer available. Discover other messages.',
      );
      expect(en.body.errorCode).toBe('NOT_FOUND');
      const fr = await api()
        .get(`/api/v1/catalog/teachings/${randomUUID()}`)
        .expect(404);
      expect(fr.body.message).toBe(
        'Ce message n’est plus disponible. Découvrez d’autres prédications.',
      );
    });

    it('validation et authentification en anglais (Accept-Language)', async () => {
      const res = await api()
        .get('/api/v1/catalog/teachings')
        .query({ language: 'de' })
        .set('Accept-Language', 'en-GB')
        .expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
      expect(res.body.message).toBe(
        'Choose the message language from the options provided.',
      );
      expect(res.body.fields.language).toBe(res.body.message);
      const auth = await api()
        .get('/api/v1/auth/me')
        .set('Accept-Language', 'en')
        .expect(401);
      expect(auth.body.message).toBe(
        'To continue, please sign in. It only takes a moment.',
      );
    });

    it('code OTP erroné en anglais', async () => {
      const res = await api()
        .post('/api/v1/auth/otp/verify')
        .query({ lang: 'en' })
        .send({ country: 'CI', phone: randomCiPhone(), code: '0000' });
      expect(res.status).toBe(401);
      expect(res.body.message).toBe(
        'This code doesn’t match or has expired. Check it or request a new one.',
      );
    });
  });
});

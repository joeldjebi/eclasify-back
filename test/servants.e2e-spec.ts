import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { PushNotifyService } from '../src/push/push-notify.service';
import { createTestApp, loginSuperAdmin, randomCiPhone } from './helpers';

/**
 * Serviteurs de Dieu : profils solo réservés aux personnes sans église. Demande, identité,
 * validation par le Super Admin, annuaire, abonnements, signalements, types gérés par le Super
 * Admin, et règle « pas d'église » (blocage, refus ou suspension automatique, réactivation).
 * Base de test persistante : tout ce que ce fichier crée est supprimé à la fin.
 */
describe('Serviteurs (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Srv${Date.now().toString(36)}`;
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-servant-test-'));
  const selfie = join(dir, 'selfie.jpg');

  let superAdmin: string;
  let countryId: string;
  let pushSpy: jest.SpyInstance;
  let pasteur: { id: string; slug: string };
  let prophete: { id: string; slug: string };
  const users: Record<
    string,
    { id: string; token: string; phone: string; local: string }
  > = {};
  const userIds: string[] = [];
  const orgIds: string[] = [];
  const typeIds: string[] = [];
  const t = (k: string) => users[k].token;
  const profiles: Record<string, string> = {};

  const makeUser = async (
    key: string,
    firstName: string,
    lastName: string,
    withCountry = true,
  ) => {
    const local = randomCiPhone();
    const phone = `+225${local}`;
    const u = await prisma.user.create({
      data: {
        phone,
        firstName,
        lastName,
        countryId: withCountry ? countryId : undefined,
      },
    });
    userIds.push(u.id);
    const { accessToken } = await app.get(TokenService).issue(u.id);
    users[key] = { id: u.id, token: accessToken, phone, local };
  };

  const apply = (key: string, body: Record<string, unknown> = {}) =>
    api()
      .post('/api/v1/me/servant')
      .set(bearer(t(key)))
      .send({
        typeId: prophete.id,
        displayName: `Prophète ${tag} ${key}`,
        bio: 'Ministère de délivrance et d’évangélisation.',
        city: 'Abidjan',
        links: { facebook: 'https://facebook.com/prophete', tiktok: '' },
        noChurch: true,
        ...body,
      });

  const submitKyc = (key: string) =>
    api()
      .post('/api/v1/me/servant/kyc')
      .set(bearer(t(key)))
      .field('fullName', `Nom ${key} Complet`)
      .field('idType', 'CNI')
      .field('idNumber', 'CI0099887766')
      .attach('selfie', selfie);

  const setStatus = (id: string, body: Record<string, unknown>) =>
    api()
      .patch(`/api/v1/admin/servants/${id}/status`)
      .set(bearer(superAdmin))
      .send(body);

  const mine = (key: string) =>
    api()
      .get('/api/v1/me/servant')
      .set(bearer(t(key)));

  /** Demande + identité + validation par le Super Admin. */
  const becomeServant = async (key: string, typeId = prophete.id) => {
    const res = await apply(key, { typeId }).expect(201);
    profiles[key] = res.body.id as string;
    await submitKyc(key).expect(200);
    await setStatus(profiles[key], { status: 'VERIFIED' }).expect(200);
  };

  /** Ministère inscrit par la personne (elle en devient ORG_ADMIN). */
  const createMinistry = async (key: string) => {
    const res = await api()
      .post('/api/v1/organizations')
      .set(bearer(t(key)))
      .send({ country: 'CI', name: `Église ${tag} ${key}`, city: 'Abidjan' })
      .expect(201);
    orgIds.push(res.body.id as string);
    return res.body as { id: string; mainBranchId: string };
  };

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x480',
      '-frames:v',
      '1',
      selfie,
    ]);
    app = await createTestApp();
    prisma = app.get(PrismaService);
    pushSpy = jest.spyOn(app.get(PushNotifyService), 'notifyUsers');
    superAdmin = await loginSuperAdmin(app);
    countryId = (
      await prisma.country.findUniqueOrThrow({ where: { iso2: 'CI' } })
    ).id;
    pasteur = await prisma.servantType.findUniqueOrThrow({
      where: { slug: 'pasteur' },
    });
    prophete = await prisma.servantType.findUniqueOrThrow({
      where: { slug: 'prophete' },
    });
    await makeUser('jean', 'Jean', `Kouassi${tag}`);
    await makeUser('marie', 'Marie', `Yao${tag}`);
    await makeUser('fidele', 'Paul', `Fidele${tag}`);
    await makeUser('pasteurEglise', 'David', `Kone${tag}`);
    await makeUser('homonyme', 'David', `Kone${tag}`);
    await makeUser('sansPays', 'Luc', `Sanspays${tag}`, false);
    await makeUser('intercesseur', 'Esther', `Ange${tag}`);
    await makeUser('bientotEglise', 'Samuel', `Bamba${tag}`);
    await makeUser('demandeur', 'Ruth', `Toure${tag}`);
  });

  afterAll(async () => {
    try {
      await prisma.servantProfile.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.mediaFile.deleteMany({
        where: { uploadedById: { in: userIds } },
      });
      await prisma.intercessorProfile.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.servantType.deleteMany({ where: { id: { in: typeIds } } });
      await prisma.branchRole.deleteMany({
        where: { branch: { organizationId: { in: orgIds } } },
      });
      await prisma.branch.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: userIds } },
      });
      await prisma.refreshToken.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await app.close();
    }
  });

  describe('Types', () => {
    it('liste publique : Pasteur et Prophète, dans l’ordre, en français ou en anglais', async () => {
      const fr = await api().get('/api/v1/servant-types').expect(200);
      const slugs = (fr.body as { slug: string }[]).map((x) => x.slug);
      expect(slugs.indexOf('pasteur')).toBeLessThan(slugs.indexOf('prophete'));
      expect(fr.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: 'prophete',
            name: 'Prophète',
            namePlural: 'Prophètes',
            iconKey: 'flame',
          }),
        ]),
      );
      const en = await api().get('/api/v1/servant-types?lang=en').expect(200);
      expect(en.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ slug: 'pasteur', name: 'Pastor' }),
        ]),
      );
    });

    it('le Super Admin ajoute, réordonne, désactive et supprime un type', async () => {
      await api()
        .get('/api/v1/admin/servant-types')
        .set(bearer(t('fidele')))
        .expect(403);
      const created = await api()
        .post('/api/v1/admin/servant-types')
        .set(bearer(superAdmin))
        .send({
          name: `Chantre ${tag}`,
          nameEn: 'Worship leader',
          namePlural: `Chantres ${tag}`,
          iconKey: 'music',
        })
        .expect(201);
      typeIds.push(created.body.id as string);
      expect(created.body).toMatchObject({ isActive: true, total: 0 });
      await api()
        .post('/api/v1/admin/servant-types')
        .set(bearer(superAdmin))
        .send({ name: 'X', namePlural: 'Xs', iconKey: 'inconnue' })
        .expect(400);
      // Nouvel ordre : le type créé passe en premier
      const all = await api()
        .get('/api/v1/admin/servant-types')
        .set(bearer(superAdmin))
        .expect(200);
      const ids = (all.body as { id: string }[]).map((x) => x.id);
      const reordered = [
        created.body.id as string,
        ...ids.filter((id) => id !== created.body.id),
      ];
      await api()
        .post('/api/v1/admin/servant-types/reorder')
        .set(bearer(superAdmin))
        .send({ ids: reordered })
        .expect(200);
      let pub = await api().get('/api/v1/servant-types').expect(200);
      expect(pub.body[0].id).toBe(created.body.id);
      // Désactivé : disparaît de la liste publique
      await api()
        .patch(`/api/v1/admin/servant-types/${created.body.id}`)
        .set(bearer(superAdmin))
        .send({ isActive: false })
        .expect(200);
      pub = await api().get('/api/v1/servant-types').expect(200);
      expect(
        (pub.body as { id: string }[]).some((x) => x.id === created.body.id),
      ).toBe(false);
      // Un type désactivé n'est plus proposé à la demande
      await apply('fidele', { typeId: created.body.id }).expect(400);
      // Remise dans l'ordre d'origine, puis suppression (aucun profil)
      await api()
        .post('/api/v1/admin/servant-types/reorder')
        .set(bearer(superAdmin))
        .send({ ids })
        .expect(200);
      await api()
        .delete(`/api/v1/admin/servant-types/${created.body.id}`)
        .set(bearer(superAdmin))
        .expect(204);
    });
  });

  describe('Demande', () => {
    it('éligibilité d’un fidèle sans église', async () => {
      const res = await api()
        .get('/api/v1/me/servant/eligibility')
        .set(bearer(t('jean')))
        .expect(200);
      expect(res.body).toEqual({
        hasProfile: false,
        status: null,
        church: null,
        canApply: true,
      });
    });

    it('contrôle la déclaration, les liens, le pays et le type', async () => {
      await apply('jean', { noChurch: false }).expect(400);
      await apply('jean', { noChurch: undefined }).expect(400);
      await apply('jean', {
        links: { youtube: 'https://exemple.com/x' },
      }).expect(400);
      await apply('jean', { links: { website: 'http://site.ci' } }).expect(400);
      await apply('jean', { displayName: 'J' }).expect(400);
      await apply('jean', {
        typeId: '7d1f1c1e-1111-4111-8111-111111111111',
      }).expect(400);
      await apply('sansPays').expect(400);
    });

    it('crée le profil EN ATTENTE, avec adresse publique et liens nettoyés', async () => {
      const res = await apply('jean').expect(201);
      profiles.jean = res.body.id as string;
      expect(res.body).toMatchObject({
        status: 'PENDING',
        type: { slug: 'prophete', name: 'Prophète' },
        city: 'Abidjan',
        links: { facebook: 'https://facebook.com/prophete' },
        identity: { status: null, source: null },
        stats: { followers: 0 },
      });
      expect(res.body.slug).toBe(
        `prophete-${tag.toLowerCase()}-jean`.slice(0, 90),
      );
      await apply('jean').expect(409);
      const elig = await api()
        .get('/api/v1/me/servant/eligibility')
        .set(bearer(t('jean')))
        .expect(200);
      expect(elig.body).toMatchObject({
        hasProfile: true,
        status: 'PENDING',
        canApply: false,
      });
      // Pas encore public
      await api().get(`/api/v1/servants/${res.body.slug}`).expect(404);
    });

    it('validation refusée sans identité', async () => {
      await setStatus(profiles.jean, { status: 'VERIFIED' }).expect(409);
    });

    it('identité : numéro chiffré, selfie privé, puis validation par le Super Admin', async () => {
      const kyc = await submitKyc('jean').expect(200);
      expect(kyc.body).toMatchObject({
        status: 'PENDING',
        source: 'SERVANT',
        hasSelfie: true,
      });
      expect(kyc.body.idNumber).toMatch(/^•+7766$/);
      const k = await prisma.servantKyc.findUniqueOrThrow({
        where: { servantId: profiles.jean },
        include: { selfie: true },
      });
      expect(k.idNumberEnc).not.toContain('CI0099887766');
      expect(k.selfie?.originalPath).toContain(
        `servants/${profiles.jean}/kyc/`,
      );

      const detail = await api()
        .get(`/api/v1/admin/servants/${profiles.jean}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.kyc.idNumber).toBe('CI0099887766');
      expect(detail.body.kyc.selfieUrl).toBeTruthy();
      expect(detail.body.currentChurch).toBeNull();

      // Correction du type au moment de valider
      pushSpy.mockClear();
      const ok = await setStatus(profiles.jean, {
        status: 'VERIFIED',
        typeId: pasteur.id,
      }).expect(200);
      expect(ok.body).toMatchObject({
        status: 'VERIFIED',
        type: { slug: 'pasteur' },
        identity: { status: 'VERIFIED' },
      });
      expect(pushSpy).toHaveBeenCalledWith(
        [users.jean.id],
        expect.objectContaining({ title: 'Profil de serviteur validé' }),
      );
      await submitKyc('jean').expect(409);
    });

    it('identité d’intercesseur déjà vérifiée : reprise sans nouvelle pièce', async () => {
      const ip = await prisma.intercessorProfile.create({
        data: {
          userId: users.intercesseur.id,
          displayName: 'Esther',
          bio: 'Intercesseur',
          countryId,
          status: 'VERIFIED',
        },
      });
      await prisma.intercessorKyc.create({
        data: {
          intercessorId: ip.id,
          fullName: 'Esther Ange',
          idNumberEnc: 'v1.x.y.z',
          status: 'VERIFIED',
        },
      });
      const res = await apply('intercesseur', { typeId: pasteur.id }).expect(
        201,
      );
      profiles.intercesseur = res.body.id as string;
      expect(res.body.identity).toEqual({
        status: 'VERIFIED',
        source: 'INTERCESSOR',
        note: null,
      });
      await setStatus(profiles.intercesseur, { status: 'VERIFIED' }).expect(
        200,
      );
    });
  });

  describe('Annuaire, page, abonnement, signalement', () => {
    it('annuaire filtré par type, page publique par adresse', async () => {
      const list = await api()
        .get(`/api/v1/servants?type=pasteur&q=${tag}%20jean`)
        .expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0]).toMatchObject({
        id: profiles.jean,
        verified: true,
        type: { slug: 'pasteur' },
      });
      const none = await api()
        .get(`/api/v1/servants?type=prophete&q=${tag}`)
        .expect(200);
      expect(none.body.total).toBe(0);

      const page = await api()
        .get(`/api/v1/servants/${list.body.items[0].slug}`)
        .set(bearer(t('fidele')))
        .expect(200);
      expect(page.body).toMatchObject({
        displayName: `Prophète ${tag} jean`,
        following: false,
        isMine: false,
        links: { facebook: 'https://facebook.com/prophete' },
      });
      // Aucune donnée privée sur la page publique
      expect(JSON.stringify(page.body)).not.toMatch(/phone|CI0099|kyc/i);
      const types = await api()
        .get('/api/v1/servant-types?nonEmpty=true')
        .expect(200);
      expect(
        (types.body as { slug: string }[]).some((x) => x.slug === 'pasteur'),
      ).toBe(true);
    });

    it('suivre, ne plus suivre ; pas soi-même', async () => {
      const f = await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
      expect(f.body).toEqual({ following: true, followers: 1 });
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('jean')))
        .expect(400);
      const page = await api()
        .get(`/api/v1/servants/${profiles.jean}`)
        .set(bearer(t('fidele')))
        .expect(200);
      expect(page.body).toMatchObject({ following: true, followers: 1 });
      const me = await mine('jean').expect(200);
      expect(me.body.stats.followers).toBe(1);
      const followed = await api()
        .get('/api/v1/me/servants/following')
        .set(bearer(t('fidele')))
        .expect(200);
      expect(followed.body).toMatchObject({ total: 1 });
      expect(followed.body.items[0]).toMatchObject({
        id: profiles.jean,
        verified: true,
        followers: 1,
      });
      expect(followed.body.items[0].followedAt).toBeTruthy();
      await api().get('/api/v1/me/servants/following').expect(401);
      const u = await api()
        .delete(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
      expect(u.body).toEqual({ following: false, followers: 0 });
      const none = await api()
        .get('/api/v1/me/servants/following')
        .set(bearer(t('fidele')))
        .expect(200);
      expect(none.body.total).toBe(0);
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('fidele')))
        .expect(200);
    });

    it('signalement : un par fidèle, visible du Super Admin', async () => {
      await api()
        .post(`/api/v1/servants/${profiles.jean}/report`)
        .set(bearer(t('fidele')))
        .send({ reason: 'Demande de l’argent en privé' })
        .expect(201);
      await api()
        .post(`/api/v1/servants/${profiles.jean}/report`)
        .set(bearer(t('fidele')))
        .send({ reason: 'Encore' })
        .expect(409);
      const list = await api()
        .get(`/api/v1/admin/servants?reported=true&q=${tag}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({ id: profiles.jean, reportsCount: 1 }),
      ]);
    });
  });

  describe('Modification', () => {
    it('la biographie seule garde la validation ; le nom repasse en attente', async () => {
      const bio = await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('intercesseur')))
        .send({ bio: 'Nouvelle présentation' })
        .expect(200);
      expect(bio.body.status).toBe('VERIFIED');
      const renamed = await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('intercesseur')))
        .send({ displayName: 'Pasteure Esther A.' })
        .expect(200);
      expect(renamed.body.status).toBe('PENDING');
      await api().get(`/api/v1/servants/${profiles.intercesseur}`).expect(404);
      await setStatus(profiles.intercesseur, { status: 'VERIFIED' }).expect(
        200,
      );
    });
  });

  describe('Règle « pas d’église »', () => {
    let church: { id: string; mainBranchId: string };

    it('un responsable d’église ne peut pas demander de profil solo', async () => {
      church = await createMinistry('pasteurEglise');
      const elig = await api()
        .get('/api/v1/me/servant/eligibility')
        .set(bearer(t('pasteurEglise')))
        .expect(200);
      expect(elig.body).toMatchObject({
        canApply: false,
        church: { id: church.id },
      });
      const res = await apply('pasteurEglise').expect(403);
      expect(res.body.message).toContain(`Église ${tag} pasteurEglise`);
      // En anglais, le nom de l'église est gardé
      const en = await apply('pasteurEglise')
        .set('Accept-Language', 'en')
        .expect(403);
      expect(en.body.message).toBe(
        `You preach in Église ${tag} pasteurEglise: your ministry goes through this church, on pro.eclesify.com.`,
      );
    });

    it('le Super Admin voit les homonymes parmi les prédicateurs d’église', async () => {
      const res = await apply('homonyme', {
        displayName: `Prophète David Kone${tag}`,
      }).expect(201);
      profiles.homonyme = res.body.id as string;
      const detail = await api()
        .get(`/api/v1/admin/servants/${profiles.homonyme}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(detail.body.similarPreachers).toEqual([
        expect.objectContaining({
          id: users.pasteurEglise.id,
          churches: [expect.objectContaining({ id: church.id })],
        }),
      ]);
    });

    it('un serviteur validé nommé prédicateur d’une église est suspendu automatiquement', async () => {
      pushSpy.mockClear();
      await api()
        .post(`/api/v1/branches/${church.mainBranchId}/members`)
        .set(bearer(t('pasteurEglise')))
        .send({
          country: 'CI',
          phone: users.jean.local,
          role: 'PREACHER',
          firstName: 'Jean',
          lastName: 'Kouassi',
        })
        .expect(201);
      const me = await mine('jean').expect(200);
      expect(me.body).toMatchObject({
        status: 'SUSPENDED',
        suspensionReason: 'CHURCH_ROLE',
        church: { id: church.id },
        canRequestReactivation: true,
      });
      expect(me.body.verificationNote).toContain(`Église ${tag} pasteurEglise`);
      expect(pushSpy).toHaveBeenCalledWith(
        [users.jean.id],
        expect.objectContaining({ title: 'Profil de serviteur suspendu' }),
      );
      // Page publique masquée, plus d'abonnement possible, modification refusée
      await api().get(`/api/v1/servants/${profiles.jean}`).expect(404);
      await api()
        .post(`/api/v1/servants/${profiles.jean}/follow`)
        .set(bearer(t('marie')))
        .expect(404);
      await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('jean')))
        .send({ bio: 'x' })
        .expect(403);
      // Le Super Admin ne peut pas le revalider tant qu'il prêche dans l'église
      await setStatus(profiles.jean, { status: 'VERIFIED' }).expect(409);
    });

    it('réactivation : refusée tant qu’il prêche, possible une fois sorti de l’église', async () => {
      await api()
        .post('/api/v1/me/servant/reactivation')
        .set(bearer(t('jean')))
        .expect(403);
      await prisma.branchRole.deleteMany({
        where: { userId: users.jean.id, branchId: church.mainBranchId },
      });
      const res = await api()
        .post('/api/v1/me/servant/reactivation')
        .set(bearer(t('jean')))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'PENDING',
        church: null,
        suspensionReason: null,
      });
      expect(res.body.reactivationRequestedAt).toBeTruthy();
      await setStatus(profiles.jean, { status: 'VERIFIED' }).expect(200);
      // Les abonnés sont gardés
      const page = await api().get(`/api/v1/servants/${profiles.jean}`);
      expect(page.body.followers).toBe(1);
    });

    it('une demande en attente est close si la personne inscrit son ministère', async () => {
      const res = await apply('bientotEglise').expect(201);
      await createMinistry('bientotEglise');
      const me = await mine('bientotEglise').expect(200);
      expect(me.body).toMatchObject({ status: 'REJECTED' });
      expect(me.body.verificationNote).toContain(`Église ${tag} bientotEglise`);
      // Corriger son profil ne suffit pas : il a toujours une église
      await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('bientotEglise')))
        .send({ bio: 'Je reviens' })
        .expect(403);
      expect(res.body.id).toBeTruthy();
    });

    it('église remise en état par le Super Admin : ses responsables perdent leur profil solo', async () => {
      await becomeServant('marie');
      const ministry = await createMinistry('demandeur');
      await api()
        .patch(`/api/v1/admin/organizations/${ministry.id}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'REJECTED', note: 'Pièces manquantes' })
        .expect(200);
      // Église refusée : elle ne compte pas, Marie peut y être nommée sans effet
      await prisma.branchRole.create({
        data: {
          userId: users.marie.id,
          branchId: ministry.mainBranchId,
          role: 'BRANCH_ADMIN',
        },
      });
      expect((await mine('marie').expect(200)).body.status).toBe('VERIFIED');
      await api()
        .patch(`/api/v1/admin/organizations/${ministry.id}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      expect((await mine('marie').expect(200)).body).toMatchObject({
        status: 'SUSPENDED',
        suspensionReason: 'CHURCH_ROLE',
      });
    });
  });

  describe('Console Super Admin', () => {
    it('liste par statut avec compteurs ; refus avec motif obligatoire', async () => {
      const list = await api()
        .get(`/api/v1/admin/servants?status=PENDING&q=${tag}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(list.body.items.map((x: { id: string }) => x.id)).toContain(
        profiles.homonyme,
      );
      expect(list.body.counts.PENDING).toBeGreaterThan(0);
      await setStatus(profiles.homonyme, { status: 'REJECTED' }).expect(400);
      const rej = await setStatus(profiles.homonyme, {
        status: 'REJECTED',
        note: 'Nom trop proche d’un pasteur d’église',
      }).expect(200);
      expect(rej.body.status).toBe('REJECTED');
      const me = await mine('homonyme').expect(200);
      expect(me.body.verificationNote).toBe(
        'Nom trop proche d’un pasteur d’église',
      );
    });

    it('refus de l’identité seule : le serviteur la renvoie', async () => {
      await apply('fidele').expect(201);
      const id = (await mine('fidele')).body.id as string;
      await submitKyc('fidele').expect(200);
      await api()
        .post(`/api/v1/admin/servants/${id}/kyc/reject`)
        .set(bearer(superAdmin))
        .send({ note: 'Selfie flou' })
        .expect(200);
      const kyc = await api()
        .get('/api/v1/me/servant/kyc')
        .set(bearer(t('fidele')))
        .expect(200);
      expect(kyc.body).toMatchObject({
        status: 'REJECTED',
        note: 'Selfie flou',
      });
      await setStatus(id, { status: 'VERIFIED' }).expect(409);
      await submitKyc('fidele').expect(200);
      await setStatus(id, { status: 'VERIFIED' }).expect(200);
    });

    it('suspension par le Super Admin : pas de réactivation par le serviteur', async () => {
      const id = (await mine('fidele')).body.id as string;
      await setStatus(id, { status: 'SUSPENDED', note: 'Signalements' }).expect(
        200,
      );
      const me = await mine('fidele').expect(200);
      expect(me.body).toMatchObject({
        suspensionReason: 'ADMIN',
        canRequestReactivation: false,
      });
      await api()
        .post('/api/v1/me/servant/reactivation')
        .set(bearer(t('fidele')))
        .expect(409);
    });

    it('un type utilisé ne se supprime pas', async () => {
      const res = await api()
        .delete(`/api/v1/admin/servant-types/${pasteur.id}`)
        .set(bearer(superAdmin))
        .expect(409);
      expect(res.body.message).toMatch(/désactivez-le/);
    });
  });

  describe('Photo du profil = selfie du compte', () => {
    it('serviteur et intercesseur affichent le selfie du fidèle ; un lien envoyé est ignoré', async () => {
      await makeUser('photo', 'Anne', `Selfie${tag}`);
      const link = 'https://exemple.com/photo.png';

      // Pas encore de selfie : pas de photo, même si une ancienne version de l'app envoie un lien
      const applied = await apply('photo', { photoUrl: link }).expect(201);
      expect(applied.body.photoUrl).toBeNull();
      profiles.photo = applied.body.id as string;
      const inter = await api()
        .post('/api/v1/me/intercessor')
        .set(bearer(t('photo')))
        .send({ displayName: `Anne ${tag}`, bio: 'Je prie.', photoUrl: link })
        .expect(201);
      expect(inter.body.photoUrl).toBeNull();

      // Selfie du compte : il devient la photo des deux profils
      await api()
        .post('/api/v1/auth/me/avatar')
        .set(bearer(t('photo')))
        .attach('file', selfie, { contentType: 'image/jpeg' })
        .expect(200);
      const own = await api()
        .get('/api/v1/me/servant')
        .set(bearer(t('photo')))
        .expect(200);
      expect(own.body.photoUrl).toContain('/api/v1/files/');
      const myInter = await api()
        .get('/api/v1/me/intercessor')
        .set(bearer(t('photo')))
        .expect(200);
      expect(myInter.body.photoUrl).toContain('/api/v1/files/');

      // Modifier le profil avec un lien : ignoré, le selfie reste
      const edited = await api()
        .patch('/api/v1/me/servant')
        .set(bearer(t('photo')))
        .send({ bio: 'Ministère de prière.', photoUrl: link })
        .expect(200);
      expect(edited.body.photoUrl).toContain('/api/v1/files/');

      // Page publique et console : le selfie aussi
      await submitKyc('photo').expect(200);
      await setStatus(profiles.photo, { status: 'VERIFIED' }).expect(200);
      const page = await api()
        .get(`/api/v1/servants/${own.body.slug as string}`)
        .expect(200);
      expect(page.body.photoUrl).toContain('/api/v1/files/');
      expect(page.body.user).toBeUndefined();
      const admin = await api()
        .get(`/api/v1/admin/servants/${profiles.photo}`)
        .set(bearer(superAdmin))
        .expect(200);
      expect(admin.body.photoUrl).toContain('/api/v1/files/');
      expect(admin.body.user.avatar).toBeUndefined();
      expect(admin.body.kyc).toMatchObject({
        idType: 'CNI',
        idTypeLabel: 'Carte nationale d’identité',
      });

      // Selfie retiré : plus de photo
      await api()
        .delete('/api/v1/auth/me/avatar')
        .set(bearer(t('photo')))
        .expect(200);
      const after = await api()
        .get('/api/v1/me/servant')
        .set(bearer(t('photo')))
        .expect(200);
      expect(after.body.photoUrl).toBeNull();
    });
  });
});

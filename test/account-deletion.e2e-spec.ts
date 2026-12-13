import { INestApplication } from '@nestjs/common';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AccountDeletionService } from '../src/auth/account-deletion.service';
import { hashPassword } from '../src/auth/password';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { createTestApp, loginSuperAdmin, randomCiPhone } from './helpers';

/**
 * Suppression du compte : demande, confirmation (code SMS ou mot de passe), délai de grâce
 * annulé par une reconnexion, anonymisation immédiate ou programmée, refus pour le seul
 * administrateur d'une organisation.
 */
describe('Suppression du compte (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Del${Date.now()}`;
  let countryId: string;
  let superAdmin: string;

  /** Fidèle créé en base, avec une session (jetons d'accès et de renouvellement). */
  const believer = async (data: { email?: string; password?: string } = {}) => {
    const local = randomCiPhone();
    const user = await prisma.user.create({
      data: {
        phone: `+225${local}`,
        countryId,
        firstName: 'Awa',
        lastName: tag,
        email: data.email,
        passwordHash: data.password ? await hashPassword(data.password) : null,
      },
    });
    const tokens = await app.get(TokenService).issue(user.id);
    return { id: user.id, local, phone: user.phone!, ...tokens };
  };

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

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    countryId = (
      await prisma.country.findUniqueOrThrow({ where: { iso2: 'CI' } })
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('exige une session', () =>
    api().post('/api/v1/auth/me/deletion/request').expect(401));

  it('compte avec numéro : code SMS, puis suppression programmée dans 30 jours', async () => {
    const u = await believer();
    const req = await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(u.accessToken))
      .expect(200);
    expect(req.body).toMatchObject({
      method: 'code',
      phone: u.phone,
      graceDays: 30,
      passwordAllowed: false,
    });
    expect(req.body.retryAfterSec).toBeGreaterThan(0);

    // Sans preuve, ou avec un mauvais code : refus
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .send({})
      .expect(400);
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .send({ code: '0000' })
      .expect(401);
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .send({ code: '2604', reason: 'INVALIDE' })
      .expect(400);

    const res = await api()
      .delete('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .send({ code: '2604', reason: 'NOT_USEFUL' })
      .expect(200);
    expect(res.body.status).toBe('scheduled');
    const due = new Date(res.body.deletionScheduledAt as string).getTime();
    expect(Math.abs(due - (Date.now() + 30 * 86_400_000))).toBeLessThan(60_000);

    // Déconnecté partout : le renouvellement de session échoue
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: u.refreshToken })
      .expect(401);

    // Visible dans /auth/me tant que le jeton d'accès est valide
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .expect(200);
    expect(me.body.deletionScheduledAt).toBe(res.body.deletionScheduledAt);

    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: u.id, action: 'account.deletion_schedule' },
    });
    expect(log.data).toEqual({ reason: 'NOT_USEFUL', graceDays: 30 });
  });

  it('se reconnecter pendant le délai annule la suppression', async () => {
    const u = await believer();
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(u.accessToken))
      .send({ code: '2604' })
      .expect(200);

    const login = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone: u.local, code: '2604' })
      .expect(200);
    expect(login.body.deletionCancelled).toBe(true);
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(login.body.accessToken as string))
      .expect(200);
    expect(me.body.deletionScheduledAt).toBeNull();
    expect(me.body.id).toBe(u.id);

    // Connexion suivante : rien à annuler
    const again = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone: u.local, code: '2604' })
      .expect(200);
    expect(again.body.deletionCancelled).toBeUndefined();
  });

  it('compte e-mail sans numéro : mot de passe ; connexion par mot de passe annule ; bouton Annuler', async () => {
    const email = `${tag.toLowerCase()}-pw@exemple.com`;
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword('motdepasse1'),
        firstName: 'Paul',
      },
    });
    const { accessToken } = await app.get(TokenService).issue(user.id);
    const req = await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(accessToken))
      .expect(200);
    expect(req.body).toEqual({ method: 'password', graceDays: 30 });

    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(accessToken))
      .send({ password: 'mauvais-mdp' })
      .expect(401);
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(accessToken))
      .send({ password: 'motdepasse1' })
      .expect(200);

    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email, password: 'motdepasse1' })
      .expect(200);
    expect(login.body.deletionCancelled).toBe(true);

    // Nouvelle demande, annulée cette fois par le bouton « Annuler la suppression »
    const token = login.body.accessToken as string;
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(token))
      .send({ password: 'motdepasse1' })
      .expect(200);
    const cancelled = await api()
      .post('/api/v1/auth/me/deletion/cancel')
      .set(bearer(token))
      .expect(200);
    expect(cancelled.body.deletionScheduledAt).toBeNull();
  });

  it('suppression immédiate : anonymisation complète, paiements conservés sans données personnelles', async () => {
    const pastor = await believer();
    const org = await createOrg(pastor.accessToken, `${tag} Église`);
    const victim = await believer({
      email: `${tag.toLowerCase()}@exemple.com`,
    });
    const other = await believer();

    // Un enseignement publié, pour les J'aime, commentaires et reprises de lecture
    const media = await prisma.mediaFile.create({
      data: {
        organizationId: org.id,
        kind: 'AUDIO',
        originalPath: `test/${tag}/a.mp3`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 600,
        status: 'READY',
      },
    });
    const teaching = await prisma.teaching.create({
      data: {
        branchId: org.branchId,
        preacherId: pastor.id,
        createdById: pastor.id,
        title: `${tag} Message`,
        bibleReferences: [],
        mediaId: media.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
      },
    });

    // Activité de la personne
    await api()
      .put(`/api/v1/me/likes/${teaching.id}`)
      .set(bearer(victim.accessToken))
      .expect(200);
    await api()
      .put(`/api/v1/me/follows/preachers/${pastor.id}`)
      .set(bearer(victim.accessToken))
      .expect(200);
    await api()
      .put(`/api/v1/me/progress/${teaching.id}`)
      .set(bearer(victim.accessToken))
      .send({ positionSec: 30, durationSec: 600 })
      .expect((r) => expect([200, 204]).toContain(r.status));
    const mine = await api()
      .post(`/api/v1/teachings/${teaching.id}/comments`)
      .set(bearer(victim.accessToken))
      .send({ body: 'Mon commentaire personnel' })
      .expect(201);
    // Une réponse d'un autre fidèle : le commentaire supprimé reste affiché comme tel
    await api()
      .post(`/api/v1/teachings/${teaching.id}/comments`)
      .set(bearer(other.accessToken))
      .send({ body: 'Réponse', parentId: mine.body.id })
      .expect(201);
    const othersComment = await api()
      .post(`/api/v1/teachings/${teaching.id}/comments`)
      .set(bearer(other.accessToken))
      .send({ body: 'Commentaire d’un autre' })
      .expect(201);
    await api()
      .put(`/api/v1/comments/${othersComment.body.id}/like`)
      .set(bearer(victim.accessToken))
      .expect(200);
    await api()
      .post(`/api/v1/comments/${othersComment.body.id}/report`)
      .set(bearer(victim.accessToken))
      .send({ reason: 'SPAM' })
      .expect((r) => expect([200, 201]).toContain(r.status));

    // Photo de profil (fichier stocké) et paiement
    const storage = app.get(StorageService);
    const avatarKey = `users/${victim.id}/avatar/${tag}.jpg`;
    const tmp = join(await mkdtemp(join(tmpdir(), 'del-')), 'a.jpg');
    await writeFile(tmp, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await storage.put(avatarKey, tmp, 'image/jpeg');
    const avatar = await prisma.mediaFile.create({
      data: {
        kind: 'IMAGE',
        uploadedById: victim.id,
        originalPath: avatarKey,
        mimeType: 'image/jpeg',
        sizeBytes: 4,
        status: 'READY',
      },
    });
    await prisma.user.update({
      where: { id: victim.id },
      data: { avatarMediaId: avatar.id, bio: 'Ma vie' },
    });
    const payment = await prisma.payment.create({
      data: {
        reference: `${tag}-pay`,
        type: 'SEED',
        status: 'SUCCEEDED',
        amount: 5000,
        currencyCode: 'XOF',
        countryId,
        branchId: org.branchId,
        payerId: victim.id,
        payerPhone: victim.phone,
        teachingId: teaching.id,
        message: 'Merci pasteur',
      },
    });

    await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(victim.accessToken))
      .expect(200);
    const res = await api()
      .delete('/api/v1/auth/me')
      .set(bearer(victim.accessToken))
      .send({ code: '2604', immediate: true, reason: 'PRIVACY' })
      .expect(200);
    expect(res.body).toEqual({ status: 'deleted', deletionScheduledAt: null });

    // Compte anonymisé
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: victim.id },
    });
    expect(row).toMatchObject({
      status: 'DELETED',
      phone: null,
      email: null,
      passwordHash: null,
      firstName: 'Compte supprimé',
      lastName: null,
      avatarMediaId: null,
      bio: null,
    });
    expect(row.deletedAt).not.toBeNull();

    // Sessions fermées, jeton d'accès refusé
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: victim.refreshToken })
      .expect(401);
    await api()
      .get('/api/v1/auth/me')
      .set(bearer(victim.accessToken))
      .expect(401);

    // Activité effacée
    expect(await prisma.like.count({ where: { userId: victim.id } })).toBe(0);
    expect(await prisma.follow.count({ where: { userId: victim.id } })).toBe(0);
    expect(
      await prisma.playbackProgress.count({ where: { userId: victim.id } }),
    ).toBe(0);
    expect(
      await prisma.commentLike.count({ where: { userId: victim.id } }),
    ).toBe(0);
    expect(
      await prisma.commentReport.count({ where: { userId: victim.id } }),
    ).toBe(0);
    expect(
      (
        await prisma.comment.findUniqueOrThrow({
          where: { id: othersComment.body.id as string },
        })
      ).likeCount,
    ).toBe(0);

    // Commentaire : « Commentaire supprimé », sans auteur, texte effacé en base
    const list = await api()
      .get(`/api/v1/catalog/teachings/${teaching.id}/comments`)
      .expect(200);
    const shown = (
      list.body.items as {
        id: string;
        body: string;
        author: unknown;
        isDeleted: boolean;
      }[]
    ).find((c) => c.id === mine.body.id);
    expect(shown).toMatchObject({
      body: 'Commentaire supprimé',
      author: null,
      isDeleted: true,
    });
    const stored = await prisma.comment.findUniqueOrThrow({
      where: { id: mine.body.id as string },
    });
    expect(stored.body).toBe('Commentaire supprimé');

    // Photo supprimée (enregistrement et fichier)
    expect(await prisma.mediaFile.count({ where: { id: avatar.id } })).toBe(0);
    await expect(
      storage.download(avatarKey, `${tmp}.copy`),
    ).rejects.toBeDefined();

    // Paiement conservé (montant, église, date) sans numéro ni message
    const kept = await prisma.payment.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(Number(kept.amount)).toBe(5000);
    expect(kept.branchId).toBe(org.branchId);
    expect(kept.payerPhone).toBeNull();
    expect(kept.message).toBeNull();

    // Journal sans donnée personnelle
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: victim.id, action: 'account.delete' },
    });
    expect(log.data).toMatchObject({ trigger: 'immediate', reason: 'PRIVACY' });
    expect(JSON.stringify(log.data)).not.toContain(victim.local);

    // Le numéro et l'e-mail sont libres : un nouveau compte peut les utiliser
    const fresh = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ country: 'CI', phone: victim.local, code: '2604' })
      .expect(200);
    const freshMe = await api()
      .get('/api/v1/auth/me')
      .set(bearer(fresh.body.accessToken as string))
      .expect(200);
    expect(freshMe.body.id).not.toBe(victim.id);
    await api()
      .patch('/api/v1/auth/me')
      .set(bearer(fresh.body.accessToken as string))
      .send({ email: `${tag.toLowerCase()}@exemple.com` })
      .expect(200);
  });

  it('seul administrateur d’une organisation : refus 409 avec la liste ; possible après un second administrateur', async () => {
    const admin = await believer();
    const org = await createOrg(admin.accessToken, `${tag} Ministère seul`);

    const res = await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(admin.accessToken))
      .expect(409);
    expect(res.body.code).toBe('SOLE_ORG_ADMIN');
    expect(res.body.organizations).toEqual([
      { id: org.id, name: `${tag} Ministère seul` },
    ]);
    expect(res.body.message).toContain(`${tag} Ministère seul`);
    await api()
      .delete('/api/v1/auth/me')
      .set(bearer(admin.accessToken))
      .send({ code: '2604', immediate: true })
      .expect(409);

    // Un second administrateur : la suppression devient possible
    const second = await believer();
    await prisma.branchRole.create({
      data: { userId: second.id, branchId: org.branchId, role: 'ORG_ADMIN' },
    });
    await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(admin.accessToken))
      .expect(200);
  });

  it('le Super Admin ne peut pas supprimer son compte depuis l’app', async () => {
    const res = await api()
      .post('/api/v1/auth/me/deletion/request')
      .set(bearer(superAdmin))
      .expect(409);
    expect(res.body.code).toBe('SUPER_ADMIN');
  });

  it('la tâche périodique anonymise les comptes arrivés à échéance', async () => {
    const u = await believer();
    // Demande programmée (comme après DELETE /auth/me, limité à 10 par minute et par IP)
    await prisma.user.update({
      where: { id: u.id },
      data: { deletionScheduledAt: new Date(Date.now() + 30 * 86_400_000) },
    });
    const deletion = app.get(AccountDeletionService);
    // Pas encore échu
    await deletion.processDue();
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).status,
    ).toBe('ACTIVE');
    // 31 jours plus tard
    await deletion.processDue(new Date(Date.now() + 31 * 86_400_000));
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.status).toBe('DELETED');
    expect(row.phone).toBeNull();
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: u.id, action: 'account.delete' },
    });
    expect(log.data).toMatchObject({ trigger: 'scheduled' });
  });
});

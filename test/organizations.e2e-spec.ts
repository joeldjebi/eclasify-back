import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { App } from 'supertest/types';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

/**
 * Scénario : un pasteur inscrit son ministère, crée des branches,
 * nomme un responsable de branche ; le Super Admin vérifie le ministère.
 *
 *   Église mère
 *    ├── Yopougon
 *    └── Bouaké          ← responsable : branchAdmin
 *         └── Katiola
 */
describe('Organisations, branches et rôles (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  let pastor: string;
  let branchAdmin: string;
  let outsider: string;
  let superAdmin: string;
  const branchAdminPhone = randomCiPhone();

  let orgId: string;
  let mainId: string;
  let yopougonId: string;
  let bouakeId: string;
  let katiolaId: string;

  beforeAll(async () => {
    app = await createTestApp();
    superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const email = `pasteur-${Date.now()}@test.local`;
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'motdepasse-solide',
        firstName: 'Jean',
        lastName: 'Kouassi',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;

    // Un e-mail ne peut servir qu'une fois
    await api()
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'autre-mot-de-passe',
        firstName: 'A',
        lastName: 'B',
      })
      .expect(409);
  });

  afterAll(async () => {
    await app.close();
  });

  it('inscrit un ministère avec son église mère ; le créateur en est administrateur', async () => {
    await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'XX', name: 'Ministère X' })
      .expect(400);

    const res = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: 'Ministère de la Grâce', city: 'Abidjan' })
      .expect(201);
    orgId = res.body.id;
    mainId = res.body.mainBranchId;
    expect(res.body.verificationStatus).toBe('PENDING');
    expect(res.body.slug).toMatch(/^ministere-de-la-grace/);
    expect(res.body.isOrgAdmin).toBe(true);

    const mine = await api()
      .get('/api/v1/organizations/mine')
      .set(bearer(pastor))
      .expect(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0].roles).toEqual([
      { role: 'ORG_ADMIN', branchId: mainId, branchName: 'Église mère' },
    ]);
  });

  it('crée des branches et sous-branches', async () => {
    const yop = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Yopougon', city: 'Abidjan' })
      .expect(201);
    yopougonId = yop.body.id;
    expect(yop.body.parentId).toBe(mainId);

    const bke = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Bouaké', city: 'Bouaké' })
      .expect(201);
    bouakeId = bke.body.id;

    const kat = await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .send({ name: 'Katiola', parentId: bouakeId })
      .expect(201);
    katiolaId = kat.body.id;

    const list = await api()
      .get(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(pastor))
      .expect(200);
    expect(list.body).toHaveLength(4);
  });

  it('nomme un responsable de branche par son numéro', async () => {
    const res = await api()
      .post(`/api/v1/branches/${bouakeId}/members`)
      .set(bearer(pastor))
      .send({
        country: 'CI',
        phone: branchAdminPhone,
        role: 'BRANCH_ADMIN',
        firstName: 'Awa',
        lastName: 'Traoré',
      })
      .expect(201);
    expect(res.body.user.phone).toBe(`+225${branchAdminPhone}`);
    expect(res.body.user.firstName).toBe('Awa');

    // Même rôle deux fois → conflit
    await api()
      .post(`/api/v1/branches/${bouakeId}/members`)
      .set(bearer(pastor))
      .send({ country: 'CI', phone: branchAdminPhone, role: 'BRANCH_ADMIN' })
      .expect(409);

    // Le responsable se connecte par OTP avec ce numéro
    branchAdmin = await loginWithOtp(app, branchAdminPhone);
  });

  it('le responsable de branche ne voit que sa branche et ses sous-branches', async () => {
    const list = await api()
      .get(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(branchAdmin))
      .expect(200);
    const names = list.body.map((b: { name: string }) => b.name).sort();
    expect(names).toEqual(['Bouaké', 'Katiola']);

    const kat = await api()
      .get(`/api/v1/branches/${katiolaId}`)
      .set(bearer(branchAdmin))
      .expect(200);
    expect(kat.body.myRoles).toEqual(['BRANCH_ADMIN']);

    await api()
      .get(`/api/v1/branches/${yopougonId}`)
      .set(bearer(branchAdmin))
      .expect(403);
  });

  it('le responsable de branche gère l’équipe de son périmètre seulement', async () => {
    // Prédicateur dans une sous-branche : autorisé
    await api()
      .post(`/api/v1/branches/${katiolaId}/members`)
      .set(bearer(branchAdmin))
      .send({ country: 'CI', phone: randomCiPhone(), role: 'PREACHER' })
      .expect(201);

    // Branche hors de son périmètre : refusé
    await api()
      .post(`/api/v1/branches/${yopougonId}/members`)
      .set(bearer(branchAdmin))
      .send({ country: 'CI', phone: randomCiPhone(), role: 'PREACHER' })
      .expect(403);

    // Nommer un administrateur de l'organisation : refusé
    await api()
      .post(`/api/v1/branches/${mainId}/members`)
      .set(bearer(branchAdmin))
      .send({ country: 'CI', phone: randomCiPhone(), role: 'ORG_ADMIN' })
      .expect(403);

    // Créer une branche ou modifier l'organisation : réservé à l'église mère
    await api()
      .post(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(branchAdmin))
      .send({ name: 'Dabou' })
      .expect(403);
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(branchAdmin))
      .send({ name: 'Autre nom' })
      .expect(403);
  });

  it('ORG_ADMIN ne s’attribue que sur l’église mère', () =>
    api()
      .post(`/api/v1/branches/${bouakeId}/members`)
      .set(bearer(pastor))
      .send({ country: 'CI', phone: randomCiPhone(), role: 'ORG_ADMIN' })
      .expect(400));

  it('refuse l’accès à une personne extérieure', async () => {
    await api()
      .get(`/api/v1/organizations/${orgId}`)
      .set(bearer(outsider))
      .expect(403);
    await api()
      .get(`/api/v1/organizations/${orgId}/branches`)
      .set(bearer(outsider))
      .expect(403);
  });

  it('protège la structure de l’arbre', async () => {
    // Pas de boucle : Bouaké sous sa propre sous-branche
    await api()
      .patch(`/api/v1/branches/${bouakeId}`)
      .set(bearer(pastor))
      .send({ parentId: katiolaId })
      .expect(400);

    // L'église mère ne bouge pas et ne se désactive pas
    await api()
      .patch(`/api/v1/branches/${mainId}`)
      .set(bearer(pastor))
      .send({ parentId: yopougonId })
      .expect(400);
    await api()
      .patch(`/api/v1/branches/${mainId}`)
      .set(bearer(pastor))
      .send({ isActive: false })
      .expect(400);

    // Une branche avec des sous-branches actives ne se désactive pas
    await api()
      .patch(`/api/v1/branches/${bouakeId}`)
      .set(bearer(pastor))
      .send({ isActive: false })
      .expect(400);

    await api()
      .patch(`/api/v1/branches/${katiolaId}`)
      .set(bearer(pastor))
      .send({ isActive: false })
      .expect(200);
    await api()
      .patch(`/api/v1/branches/${bouakeId}`)
      .set(bearer(pastor))
      .send({ isActive: false })
      .expect(200);

    // Pas de réactivation sous une branche désactivée
    await api()
      .patch(`/api/v1/branches/${katiolaId}`)
      .set(bearer(pastor))
      .send({ isActive: true })
      .expect(400);

    // Déplacement valide : Katiola sous Yopougon, réactivée
    const moved = await api()
      .patch(`/api/v1/branches/${katiolaId}`)
      .set(bearer(pastor))
      .send({ parentId: yopougonId, isActive: true })
      .expect(200);
    expect(moved.body.parentId).toBe(yopougonId);
    expect(moved.body.isActive).toBe(true);
  });

  it('ne retire pas le dernier administrateur de l’organisation', async () => {
    const members = await api()
      .get(`/api/v1/branches/${mainId}/members`)
      .set(bearer(pastor))
      .expect(200);
    const admin = members.body.find(
      (m: { role: string }) => m.role === 'ORG_ADMIN',
    );
    await api()
      .delete(`/api/v1/branches/${mainId}/members/${admin.id}`)
      .set(bearer(pastor))
      .expect(400);
  });

  it('l’administrateur modifie les réglages de l’organisation', async () => {
    const res = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ requireContentApproval: true, financialMode: 'CENTRALIZED' })
      .expect(200);
    expect(res.body.requireContentApproval).toBe(true);
    expect(res.body.financialMode).toBe('CENTRALIZED');

    // Le mode partagé arrive en V2
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ financialMode: 'SHARED' })
      .expect(400);
  });

  it('le Super Admin vérifie le ministère', async () => {
    await api()
      .get('/api/v1/admin/organizations')
      .set(bearer(pastor))
      .expect(403);

    const pending = await api()
      .get('/api/v1/admin/organizations?status=PENDING&search=grâce')
      .set(bearer(superAdmin))
      .expect(200);
    expect(pending.body.items.map((o: { id: string }) => o.id)).toContain(
      orgId,
    );

    const detail = await api()
      .get(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(detail.body.branches).toHaveLength(4);
    expect(detail.body.admins[0].firstName).toBe('Jean');

    // Refus sans motif → 400
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'REJECTED' })
      .expect(400);

    const verified = await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    expect(verified.body.verificationStatus).toBe('VERIFIED');
    expect(verified.body.verifiedAt).not.toBeNull();
  });
});

import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  randomCiPhone,
} from './helpers';

/**
 * Scénario : l'administrateur d'un ministère envoie une image, en fait son logo,
 * puis le retire ; le logo apparaît (lien signé) partout où le ministère est affiché.
 */
describe("Logo d'un ministère (e2e)", () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const dir = mkdtempSync(join(tmpdir(), 'eclesify-logo-'));
  const imagePath = join(dir, 'logo.png');

  let pastor: string; // ORG_ADMIN
  let other: string; // ORG_ADMIN d'un autre ministère
  let superAdmin: string;
  let orgId: string;
  let slug: string;
  const orgName = `Ministère Logo ${Date.now()}`;
  let mainBranchId: string;
  let logoId: string;
  let documentId: string;
  let otherImageId: string;

  const upload = (token: string, branch: string, kind: string) =>
    api()
      .post(`/api/v1/branches/${branch}/media`)
      .set(bearer(token))
      .field('kind', kind)
      .attach('file', imagePath, { contentType: 'image/png' })
      .expect(201);

  const createOrg = async (token: string, name: string) => {
    const res = await api()
      .post('/api/v1/organizations')
      .set(bearer(token))
      .send({ country: 'CI', name })
      .expect(201);
    return res.body as { id: string; slug: string; mainBranchId: string };
  };

  /** Le lien signé doit renvoyer l'image elle-même. */
  const expectServedImage = async (url: string) => {
    const { pathname, search } = new URL(url);
    const res = await api()
      .get(pathname + search)
      .expect(200);
    expect(res.headers['content-type']).toContain('image/png');
  };

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=64x64',
      '-frames:v',
      '1',
      imagePath,
    ]);
    app = await createTestApp();
    superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    other = await loginWithOtp(app, randomCiPhone());

    const org = await createOrg(pastor, orgName);
    orgId = org.id;
    slug = org.slug;
    mainBranchId = org.mainBranchId;

    logoId = (await upload(pastor, mainBranchId, 'IMAGE')).body.id;
    documentId = (await upload(pastor, mainBranchId, 'DOCUMENT')).body.id;
    const otherOrg = await createOrg(other, `Autre Ministère ${Date.now()}`);
    otherImageId = (await upload(other, otherOrg.mainBranchId, 'IMAGE')).body
      .id;
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("n'a pas de logo par défaut", async () => {
    const res = await api()
      .get(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .expect(200);
    expect(res.body.logoUrl).toBeNull();
    expect(res.body.logoMediaId).toBeNull();
    expect(res.body.logo).toBeUndefined();
  });

  it('refuse un lien non https, un fichier invalide ou un autre ministère', async () => {
    const patch = (body: object, token = pastor) =>
      api()
        .patch(`/api/v1/organizations/${orgId}`)
        .set(bearer(token))
        .send(body);
    // Lien non https : refusé dès le contrôle de forme (aucun appel réseau)
    await patch({ logoUrl: 'http://exemple.com/logo.png' }).expect(400);
    await patch({ logoMediaId: 'pas-un-uuid' }).expect(400);
    await patch({ logoMediaId: documentId }).expect(400);
    await patch({ logoMediaId: otherImageId }).expect(400);
    await patch({ logoMediaId: '00000000-0000-4000-8000-000000000000' }).expect(
      400,
    );
    await patch({ logoMediaId: logoId }, other).expect(403);
  });

  it("définit le logo et l'expose avec un lien signé", async () => {
    const res = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ logoMediaId: logoId })
      .expect(200);
    expect(res.body.logoMediaId).toBe(logoId);
    expect(res.body.logoUrl).toContain('signature=');
    expect(res.body.logo).toBeUndefined();
    await expectServedImage(res.body.logoUrl);

    const mine = await api()
      .get('/api/v1/organizations/mine')
      .set(bearer(pastor))
      .expect(200);
    const entry = mine.body.find((o: { id: string }) => o.id === orgId);
    expect(entry.logoUrl).toContain('signature=');
    expect(entry.logo).toBeUndefined();
  });

  it('montre le logo à la console Super Admin', async () => {
    const list = await api()
      .get('/api/v1/admin/organizations')
      .query({ search: orgName })
      .set(bearer(superAdmin))
      .expect(200);
    const detail = await api()
      .get(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(detail.body.logoUrl).toContain('signature=');
    expect(detail.body.logo).toBeUndefined();
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].logoUrl).toContain('signature=');
    expect(list.body.items[0]).not.toHaveProperty('logo');
  });

  it('montre le logo dans le catalogue public une fois le ministère vérifié', async () => {
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);

    const detail = await api()
      .get(`/api/v1/catalog/organizations/${slug}`)
      .expect(200);
    expect(detail.body.logoUrl).toContain('signature=');
    expect(detail.body.logo).toBeUndefined();
    await expectServedImage(detail.body.logoUrl);

    const list = await api()
      .get('/api/v1/catalog/organizations')
      .query({ search: orgName })
      .expect(200);
    const entry = list.body.items.find((o: { id: string }) => o.id === orgId);
    expect(entry.logoUrl).toContain('signature=');
    expect(entry.logo).toBeUndefined();
  });

  it('enregistre un sigle, le met en majuscules et le montre partout', async () => {
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ acronym: 'beaucoup-trop-long' })
      .expect(400);
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ acronym: 'M P/V' })
      .expect(400);
    const res = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ acronym: ' mpv ' })
      .expect(200);
    expect(res.body.acronym).toBe('MPV');

    const mine = await api()
      .get('/api/v1/organizations/mine')
      .set(bearer(pastor))
      .expect(200);
    expect(mine.body.find((o: { id: string }) => o.id === orgId).acronym).toBe(
      'MPV',
    );
    const catalog = await api()
      .get(`/api/v1/catalog/organizations/${slug}`)
      .expect(200);
    expect(catalog.body.acronym).toBe('MPV');
    const list = await api()
      .get('/api/v1/catalog/organizations')
      .query({ search: orgName })
      .expect(200);
    expect(list.body.items[0].acronym).toBe('MPV');
  });

  it('laisse le Super Admin corriger ou retirer le sigle', async () => {
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ acronym: 'XYZ' })
      .expect(403);
    const fixed = await api()
      .patch(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(superAdmin))
      .send({ acronym: 'm.p-v2' })
      .expect(200);
    expect(fixed.body.acronym).toBe('M.P-V2');
    const list = await api()
      .get('/api/v1/admin/organizations')
      .query({ search: orgName })
      .set(bearer(superAdmin))
      .expect(200);
    expect(list.body.items[0].acronym).toBe('M.P-V2');
    const cleared = await api()
      .patch(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(superAdmin))
      .send({ acronym: '' })
      .expect(200);
    expect(cleared.body.acronym).toBeNull();
  });

  it('retire le logo', async () => {
    const res = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ logoMediaId: null })
      .expect(200);
    expect(res.body.logoMediaId).toBeNull();
    expect(res.body.logoUrl).toBeNull();

    const detail = await api()
      .get(`/api/v1/catalog/organizations/${slug}`)
      .expect(200);
    expect(detail.body.logoUrl).toBeNull();
  });
});

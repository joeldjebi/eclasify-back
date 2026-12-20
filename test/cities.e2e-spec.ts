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
 * Villes par pays (listes déroulantes « Ville ») et types de pièce d'identité. Les villes de
 * départ de la Côte d'Ivoire viennent de la migration ; ce que ce fichier ajoute est supprimé.
 */
describe('Villes et types de pièce (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tag = `Ville${Date.now().toString(36)}`;
  let superAdmin: string;
  let ciId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    superAdmin = await loginSuperAdmin(app);
    ciId = (await prisma.country.findUniqueOrThrow({ where: { iso2: 'CI' } }))
      .id;
  });

  afterAll(async () => {
    await prisma.city.deleteMany({ where: { name: { startsWith: tag } } });
    await app.close();
  });

  it('liste publique de la Côte d’Ivoire : Abidjan en tête, puis les grandes villes', async () => {
    const res = await api().get('/api/v1/countries/ci/cities').expect(200);
    const names = (res.body as { id: string; name: string }[]).map(
      (c) => c.name,
    );
    expect(names.slice(0, 3)).toEqual(['Abidjan', 'Bouaké', 'Yamoussoukro']);
    expect(names).toContain('San-Pédro');
    expect(names.length).toBeGreaterThan(30);
    expect(Object.keys(res.body[0] as object).sort()).toEqual(['id', 'name']);
    await api().get('/api/v1/countries/zz/cities').expect(404);
  });

  it('le Super Admin ajoute, renomme, retire puis supprime une ville', async () => {
    const created = await api()
      .post(`/api/v1/admin/countries/${ciId}/cities`)
      .set(bearer(superAdmin))
      .send({ name: `  ${tag}   Plage `, sortOrder: 5 })
      .expect(201);
    expect(created.body).toMatchObject({
      name: `${tag} Plage`,
      sortOrder: 5,
      isActive: true,
    });
    const id = created.body.id as string;

    // Nom déjà pris (majuscules ignorées)
    await api()
      .post(`/api/v1/admin/countries/${ciId}/cities`)
      .set(bearer(superAdmin))
      .send({ name: `${tag} plage`.toUpperCase() })
      .expect(409);

    // Ordre 5 : avant Abidjan dans la liste publique
    let list = await api().get('/api/v1/countries/CI/cities').expect(200);
    expect(list.body[0].name).toBe(`${tag} Plage`);

    await api()
      .patch(`/api/v1/admin/countries/${ciId}/cities/${id}`)
      .set(bearer(superAdmin))
      .send({ name: `${tag} Lagune`, isActive: false })
      .expect(200);
    list = await api().get('/api/v1/countries/CI/cities').expect(200);
    expect(
      (list.body as { name: string }[]).some((c) => c.name.startsWith(tag)),
    ).toBe(false);
    const all = await api()
      .get(`/api/v1/admin/countries/${ciId}/cities`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(all.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id, name: `${tag} Lagune`, isActive: false }),
      ]),
    );

    await api()
      .delete(`/api/v1/admin/countries/${ciId}/cities/${id}`)
      .set(bearer(superAdmin))
      .expect(200);
    await api()
      .patch(`/api/v1/admin/countries/${ciId}/cities/${id}`)
      .set(bearer(superAdmin))
      .send({ sortOrder: 1 })
      .expect(404);
  });

  it('un fidèle ne gère pas les villes', async () => {
    const token = await loginWithOtp(app, randomCiPhone());
    await api()
      .post(`/api/v1/admin/countries/${ciId}/cities`)
      .set(bearer(token))
      .send({ name: `${tag} Interdite` })
      .expect(403);
  });

  it('types de pièce : liste traduite, dans l’ordre', async () => {
    const fr = await api().get('/api/v1/id-document-types').expect(200);
    expect(fr.body).toEqual([
      { code: 'CNI', label: 'Carte nationale d’identité' },
      { code: 'PASSPORT', label: 'Passeport' },
      { code: 'DRIVING_LICENSE', label: 'Permis de conduire' },
      { code: 'CONSULAR_CARD', label: 'Carte consulaire' },
      { code: 'ID_ATTESTATION', label: 'Attestation d’identité' },
    ]);
    const en = await api()
      .get('/api/v1/id-document-types')
      .set('Accept-Language', 'en')
      .expect(200);
    expect(en.body[1]).toEqual({ code: 'PASSPORT', label: 'Passport' });
  });
});

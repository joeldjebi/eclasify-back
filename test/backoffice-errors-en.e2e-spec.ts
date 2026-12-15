import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, loginWithOtp, randomCiPhone } from './helpers';

type ErrorBody = {
  message: string;
  errorCode: string;
  fields?: Record<string, string>;
};

/** Indices d'une phrase française dans un message censé être en anglais. */
const FRENCH =
  /[àâçéèêëîïôûùœ]|\b(le|la|les|des|du|une|vous|votre|est|pas|ce|cette)\b/i;

/**
 * Back-office des églises en anglais : avec `Accept-Language: en`, les erreurs métier
 * (branches, membres, lives, séries, enseignements) et de validation des DTO sont
 * traduites, sans aucune phrase française. Données propres au test, supprimées à la fin.
 */
describe('Erreurs du back-office en anglais (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const tag = `bo-en-${Date.now().toString(36)}`;
  const phone = randomCiPhone();
  let token: string;
  let userId: string;
  let userPhone: string;
  let orgId: string;
  let mainId: string;
  let roleId: string;

  const en = (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`).set('Accept-Language', 'en');
  const body = (res: request.Response) => res.body as ErrorBody;
  const expectEnglish = (res: request.Response) => {
    const { message, fields } = body(res);
    expect(message).not.toMatch(FRENCH);
    for (const sentence of Object.values(fields ?? {})) {
      expect(sentence).not.toMatch(FRENCH);
    }
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    token = await loginWithOtp(app, phone);
    const me = await api()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    userId = (me.body as { id: string }).id;
    userPhone = (me.body as { phone: string }).phone;
    const ci = await prisma.country.findFirstOrThrow({ where: { iso2: 'CI' } });
    orgId = (
      await prisma.organization.create({
        data: {
          countryId: ci.id,
          name: `${tag} Church`,
          slug: tag,
          verificationStatus: 'VERIFIED',
          verifiedAt: new Date(),
        },
      })
    ).id;
    mainId = (
      await prisma.branch.create({
        data: { organizationId: orgId, name: 'Église mère' },
      })
    ).id;
    roleId = (
      await prisma.branchRole.create({
        data: { userId, branchId: mainId, role: 'ORG_ADMIN' },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.liveStream.deleteMany({ where: { organizationId: orgId } });
    await prisma.series.deleteMany({ where: { branchId: mainId } });
    await prisma.branchRole.deleteMany({ where: { branchId: mainId } });
    await prisma.branch.deleteMany({ where: { organizationId: orgId } });
    await prisma.auditLog.deleteMany({ where: { actorId: userId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.refreshToken.deleteMany({ where: { userId } });
    await prisma.otpCode.deleteMany({ where: { phone: userPhone } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
  });

  it('série invalide : phrases de validation en anglais, champ nommé', async () => {
    const res = await en(
      api().post(`/api/v1/branches/${mainId}/series`).send({ title: 'A' }),
    ).expect(400);
    expect(body(res).errorCode).toBe('VALIDATION_FAILED');
    expect(body(res).fields?.title).toBe(
      'The title is a little short (2 characters min).',
    );
    expectEnglish(res);
  });

  it('message de validation personnalisé d’un DTO : traduit', async () => {
    const res = await en(
      api()
        .post(`/api/v1/branches/${mainId}/teachings`)
        .send({
          title: 'Grace',
          themeIds: [randomUUID(), randomUUID(), randomUUID(), randomUUID()],
        }),
    ).expect(400);
    expect(body(res).fields?.themeIds).toBe('Three topics at most.');
    expectEnglish(res);

    const live = await en(
      api()
        .post(`/api/v1/organizations/${orgId}/live-streams`)
        .send({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'A' }),
    ).expect(400);
    expect(body(live).message).toBe(
      'Give the live a title (at least 2 characters).',
    );
  });

  it('église mère : ni désactivée ni privée de son dernier administrateur', async () => {
    const deactivate = await en(
      api().patch(`/api/v1/branches/${mainId}`).send({ isActive: false }),
    ).expect(400);
    expect(body(deactivate).message).toBe(
      'The main church can’t be deactivated.',
    );

    const remove = await en(
      api().delete(`/api/v1/branches/${mainId}/members/${roleId}`),
    ).expect(400);
    expect(body(remove).message).toBe(
      'The ministry’s last administrator can’t be removed. Name another administrator first.',
    );

    // Sans en-tête : toujours en français
    const fr = await api()
      .patch(`/api/v1/branches/${mainId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false })
      .expect(400);
    expect(body(fr).message).toBe("L'église mère ne peut pas être désactivée.");
  });

  it('lives : lien non reconnu, plateforme différente, live introuvable', async () => {
    const unknown = await en(
      api()
        .post('/api/v1/live-streams/detect')
        .send({ url: 'https://www.youtube.com/@MyChurch' }),
    ).expect(400);
    expect(body(unknown).message).toMatch(/^This link isn’t recognized\./);
    expectEnglish(unknown);

    const mismatch = await en(
      api().post(`/api/v1/organizations/${orgId}/live-streams`).send({
        url: 'https://youtu.be/dQw4w9WgXcQ',
        platform: 'FACEBOOK',
        title: 'Sunday service',
        startNow: true,
      }),
    ).expect(400);
    expect(body(mismatch).message).toBe(
      'This is a YouTube link, not Facebook. Check the chosen platform or paste the right link.',
    );

    const missing = await en(
      api().get(`/api/v1/live-streams/${randomUUID()}`),
    ).expect(404);
    expect(body(missing).message).toBe(
      'This live stream is no longer available.',
    );
  });

  it('envoi groupé sans brouillon : message traduit', async () => {
    const series = await en(
      api()
        .post(`/api/v1/branches/${mainId}/series`)
        .send({ title: 'Faith series' }),
    ).expect(201);
    const seriesId = (series.body as { id: string }).id;
    const res = await en(
      api().post(`/api/v1/series/${seriesId}/draft/publish`).send({}),
    ).expect(404);
    expect(body(res).message).toBe(
      'There’s no upload in progress for this series: it may already have been sent.',
    );
  });
});

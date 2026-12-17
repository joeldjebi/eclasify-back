import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { LivesService } from '../src/lives/lives.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { loginSuperAdmin, loginWithOtp, randomCiPhone } from './helpers';

/**
 * Validation des lives par le Super Admin : une église non autorisée voit ses lives relus
 * (invisibles, aucun événement temps réel) ; approbation, refus, nouveau lien, église autorisée.
 */
describe('Validation des lives (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let baseUrl: string;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const run = Date.now().toString(36);

  let superAdmin: string;
  let pastor: string;
  let orgId: string;
  let socket: Socket;
  const received: { event: string; payload: { id?: string } }[] = [];
  const eventsFor = (id: string) =>
    received.filter((r) => r.payload?.id === id).map((r) => r.event);

  function waitFor(event: string, id: string, timeoutMs = 4000) {
    return new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        if (received.some((r) => r.event === event && r.payload?.id === id))
          return resolve();
        if (Date.now() - started > timeoutMs)
          return reject(new Error(`Événement ${event} non reçu`));
        setTimeout(check, 25);
      };
      check();
    });
  }
  const yt = (prefix: string) =>
    `https://www.youtube.com/live/${`${prefix}${run}`.padEnd(11, 'x').slice(0, 11)}`;
  const settle = () => new Promise((r) => setTimeout(r, 300));

  const createLive = (
    body: Record<string, unknown>,
    token = pastor,
    org = orgId,
  ) =>
    api()
      .post(`/api/v1/organizations/${org}/live-streams`)
      .set(bearer(token))
      .send({ platform: 'YOUTUBE', title: `Culte ${run}`, ...body })
      .expect(201);

  const publicIds = async () => {
    const all = await api().get('/api/v1/lives').expect(200);
    const byOrg = await api()
      .get(`/api/v1/organizations/${orgId}/lives`)
      .expect(200);
    return {
      all: (all.body.items as { id: string }[]).map((l) => l.id),
      org: (byOrg.body.items as { id: string }[]).map((l) => l.id),
    };
  };

  const review = (id: string, action: 'approve' | 'reject', reason?: string) =>
    api()
      .patch(`/api/v1/admin/lives/${id}/review`)
      .set(bearer(superAdmin))
      .send({ action, reason });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const { port } = (
      app.getHttpServer() as unknown as import('node:net').Server
    ).address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    prisma = app.get(PrismaService);

    superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Ministère Validation Live ${run}` })
      .expect(201);
    orgId = org.body.id;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);

    socket = await new Promise<Socket>((resolve, reject) => {
      const s = io(`${baseUrl}/realtime`, {
        transports: ['websocket'],
        reconnection: false,
      });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    socket.onAny((event: string, payload: { id?: string }) =>
      received.push({ event, payload }),
    );
  });

  afterAll(async () => {
    socket?.disconnect();
    await app.close();
  });

  it('nouvelle église : non autorisée par défaut', async () => {
    const org = await api()
      .get(`/api/v1/admin/organizations/${orgId}`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(org.body.liveTrusted).toBe(false);
    const managed = await api()
      .get(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .expect(200);
    expect(managed.body.liveTrusted).toBe(false);
  });

  it('église non autorisée : live en attente, invisible et sans événement', async () => {
    const res = await createLive({
      url: yt('Pend'),
      startNow: true,
    });
    const id = res.body.id as string;
    expect(res.body).toMatchObject({ status: 'LIVE', reviewStatus: 'PENDING' });
    // « Passer en direct » et la tâche planifiée restent possibles, sans rien diffuser
    await app.get(LivesService).refreshStatuses();
    await settle();
    expect(eventsFor(id)).toEqual([]);
    const ids = await publicIds();
    expect(ids.all).not.toContain(id);
    expect(ids.org).not.toContain(id);
    await api().get(`/api/v1/lives/${id}`).expect(404);
    // Le catalogue ne montre pas l'église « en direct »
    const org = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { slug: true },
    });
    const detail = await api()
      .get(`/api/v1/catalog/organizations/${org.slug}`)
      .expect(200);
    expect(detail.body.isLive).toBe(false);

    // File de la console et badge
    const queue = await api()
      .get('/api/v1/admin/lives/review')
      .query({ organizationId: orgId })
      .set(bearer(superAdmin))
      .expect(200);
    expect(queue.body.items.map((l: { id: string }) => l.id)).toContain(id);
    expect(queue.body.pending).toBeGreaterThanOrEqual(1);
    const pending = await api()
      .get('/api/v1/admin/stats/pending')
      .set(bearer(superAdmin))
      .expect(200);
    expect(pending.body.pendingLives).toBeGreaterThanOrEqual(1);
    await api()
      .get('/api/v1/admin/lives/review')
      .set(bearer(pastor))
      .expect(403);

    // Approbation : visible et live.started
    const approved = await review(id, 'approve').expect(200);
    expect(approved.body.reviewStatus).toBe('APPROVED');
    await waitFor('live.started', id);
    expect((await publicIds()).all).toContain(id);
    await api().get(`/api/v1/lives/${id}`).expect(200);
    const audit = await prisma.auditLog.count({
      where: { entityId: id, action: 'live.approve' },
    });
    expect(audit).toBe(1);
  });

  it('approbation d’un live programmé : live.scheduled', async () => {
    const res = await createLive({
      url: yt('Sch'),
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const id = res.body.id as string;
    await settle();
    expect(eventsFor(id)).toEqual([]);
    await review(id, 'approve').expect(200);
    await waitFor('live.scheduled', id);
    expect((await publicIds()).org).toContain(id);

    // Nouveau lien : nouvelle validation, il disparaît pour les fidèles
    received.length = 0;
    const updated = await api()
      .patch(`/api/v1/live-streams/${id}`)
      .set(bearer(pastor))
      .send({ url: yt('New') })
      .expect(200);
    expect(updated.body.reviewStatus).toBe('PENDING');
    await waitFor('live.ended', id);
    expect((await publicIds()).org).not.toContain(id);
  });

  it('programmé dont l’heure passe pendant la validation : passe en direct à l’approbation', async () => {
    const res = await createLive({
      url: yt('Late'),
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const id = res.body.id as string;
    await prisma.liveStream.update({
      where: { id },
      data: { scheduledAt: new Date(Date.now() - 60_000) },
    });
    await review(id, 'approve').expect(200);
    await waitFor('live.started', id);
    const live = await api().get(`/api/v1/lives/${id}`).expect(200);
    expect(live.body.status).toBe('LIVE');
  });

  it('refus : motif obligatoire, visible par l’église, jamais publié', async () => {
    const res = await createLive({
      url: yt('Rej'),
      startNow: true,
    });
    const id = res.body.id as string;
    await review(id, 'reject').expect(400);
    const rejected = await review(
      id,
      'reject',
      'Le lien ne mène pas à un culte de votre église.',
    ).expect(200);
    expect(rejected.body).toMatchObject({
      reviewStatus: 'REJECTED',
      reviewReason: 'Le lien ne mène pas à un culte de votre église.',
    });
    const managed = await api()
      .get(`/api/v1/live-streams/${id}`)
      .set(bearer(pastor))
      .expect(200);
    expect(managed.body.reviewStatus).toBe('REJECTED');
    await settle();
    expect(eventsFor(id)).toEqual([]);
    expect((await publicIds()).all).not.toContain(id);
    expect(
      await prisma.auditLog.count({
        where: { entityId: id, action: 'live.reject' },
      }),
    ).toBe(1);
  });

  it('autorisation auditée : les lives suivants sont publiés directement', async () => {
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/live-trust`)
      .set(bearer(pastor))
      .send({ liveTrusted: true })
      .expect(403);
    // Live créé juste avant l'autorisation : en attente, invisible
    const waiting = await createLive({ url: yt('Waiting'), startNow: true });
    expect(waiting.body.reviewStatus).toBe('PENDING');
    expect((await publicIds()).all).not.toContain(waiting.body.id);
    const res = await api()
      .patch(`/api/v1/admin/organizations/${orgId}/live-trust`)
      .set(bearer(superAdmin))
      .send({ liveTrusted: true })
      .expect(200);
    expect(res.body).toMatchObject({
      organizationId: orgId,
      liveTrusted: true,
    });
    // L'autorisation valide aussi les lives en attente : visibles et annoncés
    expect(res.body.approvedPending).toBeGreaterThanOrEqual(1);
    await waitFor('live.started', waiting.body.id as string);
    expect((await publicIds()).all).toContain(waiting.body.id);
    expect(
      await prisma.auditLog.count({
        where: { entityId: waiting.body.id as string, action: 'live.approve' },
      }),
    ).toBe(1);
    const log = await prisma.auditLog.findFirst({
      where: { entityId: orgId, action: 'organization.live_trust_grant' },
    });
    expect(log?.data).toMatchObject({ previous: false, liveTrusted: true });

    const live = await createLive({
      url: yt('Ok'),
      startNow: true,
    });
    expect(live.body.reviewStatus).toBe('APPROVED');
    await waitFor('live.started', live.body.id as string);
    expect((await publicIds()).all).toContain(live.body.id);
    // Un nouveau lien d'une église autorisée ne repasse pas en validation
    const changed = await api()
      .patch(`/api/v1/live-streams/${live.body.id}`)
      .set(bearer(pastor))
      .send({ url: yt('Ok2') })
      .expect(200);
    expect(changed.body.reviewStatus).toBe('APPROVED');

    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/live-trust`)
      .set(bearer(superAdmin))
      .send({ liveTrusted: false })
      .expect(200);
    expect(
      await prisma.auditLog.count({
        where: { entityId: orgId, action: 'organization.live_trust_revoke' },
      }),
    ).toBe(1);
    const again = await createLive({
      url: yt('Again'),
      startNow: true,
    });
    expect(again.body.reviewStatus).toBe('PENDING');
  });
});

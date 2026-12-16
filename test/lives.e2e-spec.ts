import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { LivesSchedulerService } from '../src/lives/lives-scheduler.service';
import { LivesService } from '../src/lives/lives.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

type LiveBody = {
  id: string;
  platform: string;
  url: string;
  embedUrl: string | null;
  title: string;
  status: string;
  scheduledAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  org: {
    id: string;
    name: string;
    sigle: string | null;
    logoUrl: string | null;
  };
  branch: { id: string; name: string } | null;
};

/**
 * Lives : un ministère vérifié relaie ses lives YouTube, Facebook et TikTok.
 * Gestion (droits, liens, transitions de statut), lecture publique, temps réel Socket.IO,
 * modération Super Admin.
 */
describe('Lives (e2e)', () => {
  let app: INestApplication<App>;
  let baseUrl: string;
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const run = Date.now().toString(36);

  let pastor: string;
  let branchAdmin: string;
  let outsider: string;
  let superAdmin: string;
  let orgId: string;
  let orgSlug: string;
  let mainId: string;
  let yopId: string;
  let bkeId: string;

  let socket: Socket;
  const received: { event: string; payload: unknown }[] = [];

  /** Attend un événement temps réel correspondant (déjà reçu ou à venir). */
  function waitFor<T>(
    event: string,
    match: (payload: T) => boolean,
    timeoutMs = 4000,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        const hit = received.find(
          (r) => r.event === event && match(r.payload as T),
        );
        if (hit) return resolve(hit.payload as T);
        if (Date.now() - started > timeoutMs)
          return reject(new Error(`Événement ${event} non reçu`));
        setTimeout(check, 25);
      };
      check();
    });
  }

  function connect(token?: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = io(`${baseUrl}/realtime`, {
        transports: ['websocket'],
        auth: token ? { token } : undefined,
        reconnection: false,
      });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
  }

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

    superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-live-${run}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Paul',
        lastName: 'Live',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;

    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Ministère Live ${run}`, city: 'Abidjan' })
      .expect(201);
    orgId = org.body.id;
    orgSlug = org.body.slug;
    mainId = org.body.mainBranchId;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    // Église autorisée : ses lives sont publiés sans validation (voir live-review.e2e-spec.ts)
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/live-trust`)
      .set(bearer(superAdmin))
      .send({ liveTrusted: true })
      .expect(200);

    yopId = (
      await api()
        .post(`/api/v1/organizations/${orgId}/branches`)
        .set(bearer(pastor))
        .send({ name: 'Yopougon' })
        .expect(201)
    ).body.id;
    bkeId = (
      await api()
        .post(`/api/v1/organizations/${orgId}/branches`)
        .set(bearer(pastor))
        .send({ name: 'Bouaké' })
        .expect(201)
    ).body.id;
    const phone = randomCiPhone();
    await api()
      .post(`/api/v1/branches/${yopId}/members`)
      .set(bearer(pastor))
      .send({ country: 'CI', phone, role: 'BRANCH_ADMIN' })
      .expect(201);
    branchAdmin = await loginWithOtp(app, phone);

    socket = await connect();
    socket.onAny((event: string, payload: unknown) =>
      received.push({ event, payload }),
    );
  });

  afterAll(async () => {
    socket?.disconnect();
    await app.close();
  });

  it('répond au ping et accepte un jeton invalide sans couper la connexion', async () => {
    socket.emit('ping');
    const pong = await waitFor<{ at: string }>('pong', () => true);
    expect(pong.at).toBeDefined();
    const anonymous = await connect('jeton-invalide');
    expect(anonymous.connected).toBe(true);
    anonymous.disconnect();
    const identified = await connect(outsider);
    expect(identified.connected).toBe(true);
    identified.disconnect();
  });

  it('reconnaît la plateforme d’un lien collé', async () => {
    const yt = await api()
      .post('/api/v1/live-streams/detect')
      .set(bearer(pastor))
      .send({ url: 'youtu.be/dQw4w9WgXcQ' })
      .expect(200);
    expect(yt.body).toMatchObject({
      platform: 'YOUTUBE',
      videoId: 'dQw4w9WgXcQ',
      embedUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
    });
    const bad = await api()
      .post('/api/v1/live-streams/detect')
      .set(bearer(pastor))
      .send({ url: 'https://www.youtube.com/@MonEglise' })
      .expect(400);
    expect(bad.body.message).toMatch(/n'est pas reconnu/);
  });

  it('valide les lives à la création', async () => {
    const base = `/api/v1/organizations/${orgId}/live-streams`;
    // Plateforme choisie différente du lien
    const mismatch = await api()
      .post(base)
      .set(bearer(pastor))
      .send({
        url: 'https://www.facebook.com/Eglise/videos/123456/',
        platform: 'YOUTUBE',
        title: 'Culte',
        startNow: true,
      })
      .expect(400);
    expect(mismatch.body.message).toMatch(/lien Facebook, pas YouTube/);
    // Ni date ni « Maintenant »
    await api()
      .post(base)
      .set(bearer(pastor))
      .send({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'Culte' })
      .expect(400);
    // Date passée
    await api()
      .post(base)
      .set(bearer(pastor))
      .send({
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: 'Culte',
        scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
      })
      .expect(400);
    // Lien TikTok qui n'est pas un live
    await api()
      .post(base)
      .set(bearer(pastor))
      .send({
        url: 'https://www.tiktok.com/@eglise',
        title: 'Culte',
        startNow: true,
      })
      .expect(400);
  });

  it('contrôle les droits : extérieur, responsable de branche', async () => {
    const base = `/api/v1/organizations/${orgId}/live-streams`;
    const body = {
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: 'Culte',
      startNow: true,
    };
    await api().post(base).set(bearer(outsider)).send(body).expect(403);
    await api().get(base).set(bearer(outsider)).expect(403);
    await api().post(base).send(body).expect(401);
    // Branche hors de son périmètre, ou tout le ministère : refusé
    await api()
      .post(base)
      .set(bearer(branchAdmin))
      .send({ ...body, branchId: bkeId })
      .expect(403);
    await api()
      .post(base)
      .set(bearer(branchAdmin))
      .send({ ...body, branchId: mainId })
      .expect(403);
    // Sans branche : sa propre branche
    const own = await api()
      .post(base)
      .set(bearer(branchAdmin))
      .send({
        url: 'https://www.tiktok.com/@eglise.yop/live',
        title: `TikTok Yopougon ${run}`,
        scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .expect(201);
    expect(own.body.branch).toEqual({ id: yopId, name: 'Yopougon' });
    expect(own.body.platform).toBe('TIKTOK');
    expect(own.body.embedUrl).toBeNull();
    // Le responsable ne voit que les lives de sa branche
    const list = await api().get(base).set(bearer(branchAdmin)).expect(200);
    expect(list.body.items.every((l: LiveBody) => l.branch?.id === yopId)).toBe(
      true,
    );
    await api()
      .delete(`/api/v1/live-streams/${own.body.id}`)
      .set(bearer(branchAdmin))
      .expect(204);
  });

  let liveId: string;

  it('programme un live YouTube : événement live.scheduled et lecture publique', async () => {
    const scheduledAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const res = await api()
      .post(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .send({
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: `Culte du dimanche ${run}`,
        description: 'Louange et prédication',
        scheduledAt,
      })
      .expect(201);
    liveId = res.body.id;
    expect(res.body).toMatchObject({
      status: 'SCHEDULED',
      platform: 'YOUTUBE',
      embedUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
      branch: null,
      hiddenByAdmin: false,
    });

    const event = await waitFor<LiveBody>(
      'live.scheduled',
      (p) => p.id === liveId,
    );
    expect(event.org).toMatchObject({ id: orgId, sigle: null });
    expect(event.status).toBe('SCHEDULED');

    const all = await api().get('/api/v1/lives').expect(200);
    expect(all.body.items.map((l: LiveBody) => l.id)).toContain(liveId);
    const scheduled = await api()
      .get('/api/v1/lives?status=SCHEDULED')
      .expect(200);
    expect(scheduled.body.items.map((l: LiveBody) => l.id)).toContain(liveId);
    const live = await api().get('/api/v1/lives?status=LIVE').expect(200);
    expect(live.body.items.map((l: LiveBody) => l.id)).not.toContain(liveId);
    await api().get('/api/v1/lives?status=ENDED').expect(400);

    const one = await api().get(`/api/v1/lives/${liveId}`).expect(200);
    expect(Object.keys(one.body).sort()).toEqual(
      expect.arrayContaining([
        'id',
        'platform',
        'url',
        'embedUrl',
        'title',
        'description',
        'status',
        'scheduledAt',
        'startedAt',
        'endedAt',
        'org',
        'branch',
      ]),
    );
    const byOrg = await api()
      .get(`/api/v1/organizations/${orgId}/lives`)
      .expect(200);
    expect(byOrg.body.items.map((l: LiveBody) => l.id)).toEqual([liveId]);
  });

  it('reprogramme et modifie : événement live.updated', async () => {
    const scheduledAt = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const res = await api()
      .patch(`/api/v1/live-streams/${liveId}`)
      .set(bearer(pastor))
      .send({ scheduledAt, title: `Grand culte ${run}` })
      .expect(200);
    expect(res.body.scheduledAt).toBe(scheduledAt);
    await waitFor<LiveBody>(
      'live.updated',
      (p) => p.id === liveId && p.title === `Grand culte ${run}`,
    );
    await api()
      .patch(`/api/v1/live-streams/${liveId}`)
      .set(bearer(pastor))
      .send({ url: 'https://www.tiktok.com/@x' })
      .expect(400);
    await api()
      .patch(`/api/v1/live-streams/${liveId}`)
      .set(bearer(branchAdmin))
      .send({ title: 'Piratage' })
      .expect(403);
  });

  it('« Passer en direct » : live.started, isLive dans le catalogue', async () => {
    const res = await api()
      .post(`/api/v1/live-streams/${liveId}/start`)
      .set(bearer(pastor))
      .expect(200);
    expect(res.body.status).toBe('LIVE');
    expect(res.body.startedAt).not.toBeNull();
    await waitFor<LiveBody>('live.started', (p) => p.id === liveId);

    const live = await api().get('/api/v1/lives?status=LIVE').expect(200);
    expect(live.body.items.map((l: LiveBody) => l.id)).toContain(liveId);

    const detail = await api()
      .get(`/api/v1/catalog/organizations/${orgSlug}`)
      .expect(200);
    expect(detail.body.isLive).toBe(true);
    const list = await api()
      .get(
        `/api/v1/catalog/organizations?search=${encodeURIComponent(`Live ${run}`)}`,
      )
      .expect(200);
    expect(list.body.items[0]).toMatchObject({ id: orgId, isLive: true });
  });

  it('« Terminer » : live.ended, plus de live en cours', async () => {
    const res = await api()
      .post(`/api/v1/live-streams/${liveId}/end`)
      .set(bearer(pastor))
      .expect(200);
    expect(res.body.status).toBe('ENDED');
    const ended = await waitFor<{ id: string; organizationId: string }>(
      'live.ended',
      (p) => p.id === liveId,
    );
    expect(ended).toEqual({ id: liveId, organizationId: orgId });

    // Toujours consultable (page du live terminé), mais plus listé
    const one = await api().get(`/api/v1/lives/${liveId}`).expect(200);
    expect(one.body.status).toBe('ENDED');
    const byOrg = await api()
      .get(`/api/v1/organizations/${orgId}/lives`)
      .expect(200);
    expect(byOrg.body.items).toEqual([]);
    const detail = await api()
      .get(`/api/v1/catalog/organizations/${orgSlug}`)
      .expect(200);
    expect(detail.body.isLive).toBe(false);
    // Un live terminé ne repart pas
    await api()
      .post(`/api/v1/live-streams/${liveId}/start`)
      .set(bearer(pastor))
      .expect(409);
  });

  it('passe tout seul en direct à l’heure prévue, puis termine après 6 h', async () => {
    const prisma = app.get(PrismaService);
    const lives = app.get(LivesService);
    const res = await api()
      .post(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .send({
        url: 'https://www.facebook.com/Eglise/videos/987654321/',
        title: `Veillée ${run}`,
        branchId: yopId,
        scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    const id = res.body.id;
    expect(res.body.embedUrl).toBe(
      `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent('https://www.facebook.com/Eglise/videos/987654321/')}`,
    );

    await prisma.liveStream.update({
      where: { id },
      data: { scheduledAt: new Date(Date.now() - 60_000) },
    });
    await lives.refreshStatuses();
    const started = await api().get(`/api/v1/lives/${id}`).expect(200);
    expect(started.body.status).toBe('LIVE');
    await waitFor<LiveBody>('live.started', (p) => p.id === id);

    await prisma.liveStream.update({
      where: { id },
      data: { startedAt: new Date(Date.now() - 7 * 3_600_000) },
    });
    await lives.refreshStatuses();
    const ended = await api().get(`/api/v1/lives/${id}`).expect(200);
    expect(ended.body.status).toBe('ENDED');
    await waitFor('live.ended', (p: { id: string }) => p.id === id);
  });

  it('ignore silencieusement la détection YouTube sans clé', async () => {
    const scheduler = app.get(LivesSchedulerService);
    const fetchVideos = jest.fn();
    await expect(
      scheduler.syncYoutube(new Date(), { key: '', fetchVideos }),
    ).resolves.toBe(0);
    expect(fetchVideos).not.toHaveBeenCalled();
  });

  it('avec une clé YouTube, suit le début et la fin réels du live', async () => {
    const scheduler = app.get(LivesSchedulerService);
    const videoId = `Yt${run}`.padEnd(11, 'x').slice(0, 11);
    const res = await api()
      .post(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .send({
        url: `https://www.youtube.com/live/${videoId}`,
        title: `Live détecté ${run}`,
        scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    const id = res.body.id;
    const actualStart = new Date(Date.now() - 120_000).toISOString();
    const fetchVideos = jest.fn((ids: string[]) =>
      Promise.resolve(
        ids.map((vid) =>
          vid === videoId
            ? {
                id: vid,
                liveStreamingDetails: { actualStartTime: actualStart },
              }
            : { id: vid },
        ),
      ),
    );
    await scheduler.syncYoutube(new Date(), { key: 'test', fetchVideos });
    expect(fetchVideos.mock.calls[0][0]).toContain(videoId);
    const started = await api().get(`/api/v1/lives/${id}`).expect(200);
    expect(started.body.status).toBe('LIVE');
    expect(started.body.startedAt).toBe(actualStart);
    await waitFor<LiveBody>('live.started', (p) => p.id === id);

    const actualEnd = new Date().toISOString();
    await scheduler.syncYoutube(new Date(Date.now() + 3 * 60_000), {
      key: 'test',
      fetchVideos: (ids) =>
        Promise.resolve(
          ids.map((vid) => ({
            id: vid,
            liveStreamingDetails:
              vid === videoId
                ? { actualStartTime: actualStart, actualEndTime: actualEnd }
                : undefined,
          })),
        ),
    });
    const ended = await api().get(`/api/v1/lives/${id}`).expect(200);
    expect(ended.body.status).toBe('ENDED');
    expect(ended.body.endedAt).toBe(actualEnd);
  });

  it('le Super Admin masque, réaffiche et termine un live', async () => {
    const res = await api()
      .post(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .send({
        url: 'https://youtu.be/aaaaaaaaaaa',
        title: `Live à modérer ${run}`,
        startNow: true,
      })
      .expect(201);
    const id = res.body.id;
    await waitFor<LiveBody>('live.started', (p) => p.id === id);

    await api()
      .patch(`/api/v1/admin/lives/${id}/moderation`)
      .set(bearer(pastor))
      .send({ action: 'end' })
      .expect(403);
    await api()
      .patch(`/api/v1/admin/lives/${id}/moderation`)
      .set(bearer(superAdmin))
      .send({ action: 'hide' })
      .expect(400);

    const hidden = await api()
      .patch(`/api/v1/admin/lives/${id}/moderation`)
      .set(bearer(superAdmin))
      .send({ action: 'hide', reason: 'Contenu hors sujet' })
      .expect(200);
    expect(hidden.body.hiddenByAdmin).toBe(true);
    await waitFor('live.ended', (p: { id: string }) => p.id === id);
    await api().get(`/api/v1/lives/${id}`).expect(404);

    await api()
      .patch(`/api/v1/admin/lives/${id}/moderation`)
      .set(bearer(superAdmin))
      .send({ action: 'unhide' })
      .expect(200);
    await api().get(`/api/v1/lives/${id}`).expect(200);

    const ended = await api()
      .patch(`/api/v1/admin/lives/${id}/moderation`)
      .set(bearer(superAdmin))
      .send({ action: 'end' })
      .expect(200);
    expect(ended.body.status).toBe('ENDED');

    const list = await api()
      .get(`/api/v1/admin/organizations/${orgId}/lives`)
      .set(bearer(superAdmin))
      .expect(200);
    expect(list.body.total).toBeGreaterThanOrEqual(3);

    const logs = await api()
      .get(`/api/v1/admin/audit-logs?action=live`)
      .set(bearer(superAdmin))
      .expect(200);
    const actions = (logs.body.items as { action: string }[]).map(
      (l) => l.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['live.admin_hide', 'live.admin_end']),
    );
  });

  it('supprime un live : 204 puis 404, événement live.ended', async () => {
    const res = await api()
      .post(`/api/v1/organizations/${orgId}/live-streams`)
      .set(bearer(pastor))
      .send({
        url: 'https://fb.watch/abCdEf12/',
        title: `À supprimer ${run}`,
        scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    await api()
      .delete(`/api/v1/live-streams/${res.body.id}`)
      .set(bearer(pastor))
      .expect(204);
    await waitFor('live.ended', (p: { id: string }) => p.id === res.body.id);
    const gone = await api().get(`/api/v1/lives/${res.body.id}`).expect(404);
    expect(gone.body.message).toMatch(/plus disponible/);
  });

  it('enregistre les liens de chaîne de l’église', async () => {
    const res = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({
        youtubeChannelUrl: 'youtube.com/@MinistereLive',
        facebookPageUrl: 'https://www.facebook.com/MinistereLive',
        tiktokUsername: '@ministere.live',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      youtubeChannelUrl: 'https://youtube.com/@MinistereLive',
      facebookPageUrl: 'https://www.facebook.com/MinistereLive',
      tiktokUsername: 'ministere.live',
    });
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ youtubeChannelUrl: 'https://evil.com/x' })
      .expect(400);
    const detail = await api()
      .get(`/api/v1/catalog/organizations/${orgSlug}`)
      .expect(200);
    expect(detail.body.tiktokUsername).toBe('ministere.live');
    const cleared = await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ tiktokUsername: '' })
      .expect(200);
    expect(cleared.body.tiktokUsername).toBeNull();
  });

  it('404 bienveillant pour un live inconnu', async () => {
    const res = await api()
      .get('/api/v1/lives/00000000-0000-4000-8000-000000000000')
      .expect(404);
    expect(res.body.message).toMatch(/plus disponible/);
  });
});

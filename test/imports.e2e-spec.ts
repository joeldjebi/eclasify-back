import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { ImportsService } from '../src/imports/imports.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  createTestApp,
  loginSuperAdmin,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

/** Import par lien : podcast (RSS, propriété vérifiée, synchronisation) et liste de liens. */
describe('Import d’enseignements existants (e2e, faux serveur de podcast)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let imports: ImportsService;
  let server: Server;
  let base = '';
  let pastor = '';
  let outsider = '';
  let branchId = '';
  let feedId = '';
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-import-test-'));
  const runTag = Date.now().toString(36);

  // Contenu servi par le faux hébergeur
  let feedCode = '';
  let extraEpisode = '';
  const audio = () => readFileSync(join(dir, 'ep.mp3'));
  const cover = () => readFileSync(join(dir, 'cover.png'));

  const feedXml = () => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Podcast ${runTag}</title>
    <description>Messages du dimanche. ${feedCode}</description>
    <itunes:image href="${base}/cover.png"/>
    <item>
      <title>La grâce suffit</title>
      <guid>g-1</guid>
      <pubDate>Sun, 07 Dec 2026 09:00:00 GMT</pubDate>
      <description>Deuxième Corinthiens 12.</description>
      <enclosure url="${base}/ep1.mp3" type="audio/mpeg"/>
    </item>
    <item>
      <title>La paix de Dieu</title>
      <guid>g-2</guid>
      <pubDate>Sun, 14 Dec 2026 09:00:00 GMT</pubDate>
      <enclosure url="${base}/redirige" type="audio/mpeg"/>
    </item>
    <item><title>Annonce sans fichier</title><guid>g-0</guid></item>
    ${extraEpisode}
  </channel>
</rss>`;

  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      join(dir, 'ep.mp3'),
    ]);
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x64',
      '-frames:v',
      '1',
      join(dir, 'cover.png'),
    ]);
    server = createServer((req, res) => {
      const path = req.url ?? '/';
      if (path === '/feed.xml') {
        res.writeHead(200, { 'content-type': 'application/rss+xml' });
        res.end(feedXml());
      } else if (path.endsWith('.mp3')) {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(audio());
      } else if (path === '/redirige') {
        res.writeHead(302, { location: '/ep2.mp3' });
        res.end();
      } else if (path === '/cover.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(cover());
      } else if (path === '/page') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html>Partage Drive</html>');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    app = await createTestApp();
    prisma = app.get(PrismaService);
    imports = app.get(ImportsService);
    const superAdmin = await loginSuperAdmin(app);
    outsider = await loginWithOtp(app, randomCiPhone());

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `pasteur-import-${runTag}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Jean',
        lastName: 'Import',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église Import ${runTag}` })
      .expect(201);
    await api()
      .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    branchId = org.body.mainBranchId;
  });

  afterAll(async () => {
    await app.close();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });

  describe('podcast (flux RSS)', () => {
    it('ajoute le podcast : aperçu et code, rien n’est importé avant la vérification', async () => {
      const res = await api()
        .post(`/api/v1/branches/${branchId}/imports/feeds`)
        .set(bearer(pastor))
        .send({ url: `${base}/feed.xml` })
        .expect(201);
      feedId = res.body.id;
      expect(res.body).toMatchObject({
        kind: 'RSS',
        verified: false,
        title: `Podcast ${runTag}`,
        imageUrl: `${base}/cover.png`,
        counts: { pending: 0, done: 0, failed: 0, skipped: 0 },
        preview: { episodeCount: 3, importableCount: 2 },
      });
      expect(res.body.verificationCode).toMatch(/^ECLESIFY-[A-Z0-9]{6}$/);
      feedCode = res.body.verificationCode;

      // Le même flux : la même source
      const again = await api()
        .post(`/api/v1/branches/${branchId}/imports/feeds`)
        .set(bearer(pastor))
        .send({ url: `${base}/feed.xml` })
        .expect(201);
      expect(again.body.id).toBe(feedId);
    });

    it('refuse la vérification tant que le code n’est pas dans le podcast', async () => {
      const code = feedCode;
      feedCode = '';
      const res = await api()
        .post(`/api/v1/imports/${feedId}/verify`)
        .set(bearer(pastor))
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(code);
      feedCode = code;
    });

    it('un autre utilisateur ne voit ni ne vérifie l’import', async () => {
      await api()
        .get(`/api/v1/branches/${branchId}/imports`)
        .set(bearer(outsider))
        .expect(403);
      await api()
        .post(`/api/v1/imports/${feedId}/verify`)
        .set(bearer(outsider))
        .expect(403);
    });

    it('code présent : propriété vérifiée, épisodes en file (sans fichier : ignoré)', async () => {
      const res = await api()
        .post(`/api/v1/imports/${feedId}/verify`)
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.verified).toBe(true);
      expect(res.body.verificationCode).toBeNull();
      expect(res.body.counts).toEqual({
        pending: 2,
        done: 0,
        failed: 0,
        skipped: 1,
      });
    });

    it('importe chaque épisode en brouillon : titre, date, description, audio, pochette', async () => {
      expect(await imports.runPending(5)).toBe(2);
      const res = await api()
        .get(`/api/v1/imports/${feedId}`)
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.counts).toEqual({
        pending: 0,
        done: 2,
        failed: 0,
        skipped: 1,
      });
      const done = res.body.items.filter(
        (i: { status: string }) => i.status === 'DONE',
      );
      const teaching = await prisma.teaching.findUniqueOrThrow({
        where: {
          id: done.find((i: { title: string }) => i.title === 'La grâce suffit')
            .teachingId,
        },
        include: { media: true, cover: true },
      });
      expect(teaching).toMatchObject({
        status: 'DRAFT',
        title: 'La grâce suffit',
        description: 'Deuxième Corinthiens 12.',
        language: 'fr',
        branchId,
      });
      expect(teaching.preachedOn?.toISOString().slice(0, 10)).toBe(
        '2026-12-07',
      );
      expect(teaching.media?.kind).toBe('AUDIO');
      expect(teaching.cover?.kind).toBe('IMAGE');
    });

    it('synchronisation : seuls les nouveaux épisodes sont ajoutés', async () => {
      extraEpisode = `<item><title>Nouveau message</title><guid>g-3</guid><enclosure url="${base}/ep3.mp3" type="audio/mpeg"/></item>`;
      // Rien de dû tant que la dernière lecture est récente
      expect(await imports.syncDue()).toBe(0);
      await prisma.importSource.update({
        where: { id: feedId },
        data: { lastSyncAt: new Date(Date.now() - 7 * 3_600_000) },
      });
      expect(await imports.syncDue()).toBe(1);
      expect(await imports.runPending(5)).toBe(1);
      const res = await api()
        .get(`/api/v1/imports/${feedId}`)
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.counts.done).toBe(3);
    });

    it('synchronisation coupée : plus rien n’est relu', async () => {
      await api()
        .patch(`/api/v1/imports/${feedId}`)
        .set(bearer(pastor))
        .send({ autoSync: false })
        .expect(200);
      await prisma.importSource.update({
        where: { id: feedId },
        data: { lastSyncAt: new Date(0) },
      });
      expect(await imports.syncDue()).toBe(0);
    });

    it('un flux qui n’en est pas un est refusé clairement', async () => {
      const res = await api()
        .post(`/api/v1/branches/${branchId}/imports/feeds`)
        .set(bearer(pastor))
        .send({ url: `${base}/page` })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('flux de podcast');
    });
  });

  describe('liste de liens', () => {
    let linksId = '';

    it('exige l’attestation des droits', async () => {
      await api()
        .post(`/api/v1/branches/${branchId}/imports/links`)
        .set(bearer(pastor))
        .send({
          attest: false,
          items: [{ url: `${base}/a.mp3`, title: 'Culte' }],
        })
        .expect(400);
    });

    it('importe les fichiers ; une page web échoue avec un motif clair', async () => {
      const res = await api()
        .post(`/api/v1/branches/${branchId}/imports/links`)
        .set(bearer(pastor))
        .send({
          attest: true,
          items: [
            {
              url: `${base}/culte.mp3`,
              title: 'Culte de Noël',
              preachedOn: '2026-12-25',
            },
            { url: `${base}/page`, title: 'Lien Drive mal partagé' },
            { url: `${base}/culte.mp3`, title: 'Doublon ignoré' },
          ],
        })
        .expect(201);
      linksId = res.body.id;
      expect(res.body).toMatchObject({
        kind: 'LINKS',
        verified: true,
        counts: { pending: 2 },
      });
      await imports.runPending(5);
      const after = await api()
        .get(`/api/v1/imports/${linksId}`)
        .set(bearer(pastor))
        .expect(200);
      expect(after.body.counts).toMatchObject({ done: 1, failed: 1 });
      const failed = after.body.items.find(
        (i: { status: string }) => i.status === 'FAILED',
      );
      expect(failed.error).toContain('page web');
      const done = after.body.items.find(
        (i: { status: string }) => i.status === 'DONE',
      );
      const t = await prisma.teaching.findUniqueOrThrow({
        where: { id: done.teachingId },
      });
      expect(t.preachedOn?.toISOString().slice(0, 10)).toBe('2026-12-25');
    });

    it('relance les échecs puis supprime l’import (les brouillons restent)', async () => {
      const retried = await api()
        .post(`/api/v1/imports/${linksId}/retry`)
        .set(bearer(pastor))
        .expect(200);
      expect(retried.body.counts).toMatchObject({ pending: 1, failed: 0 });
      const before = await prisma.teaching.count({ where: { branchId } });
      await api()
        .delete(`/api/v1/imports/${linksId}`)
        .set(bearer(pastor))
        .expect(200);
      await api()
        .get(`/api/v1/imports/${linksId}`)
        .set(bearer(pastor))
        .expect(404);
      expect(await prisma.teaching.count({ where: { branchId } })).toBe(before);
    });

    it('liste les imports de la branche', async () => {
      const res = await api()
        .get(`/api/v1/branches/${branchId}/imports`)
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.map((s: { id: string }) => s.id)).toEqual([feedId]);
    });
  });
});

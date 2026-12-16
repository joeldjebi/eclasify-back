import { INestApplication } from '@nestjs/common';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { HlsStatus } from '../src/generated/prisma/client';
import { backfillHls } from '../src/media/hls/hls-backfill';
import { HlsPlaylistService } from '../src/media/hls/hls-playlist.service';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { LocalStorageDriver } from '../src/storage/local-storage.driver';
import { createTestApp, loginSuperAdmin, markVerifiedByToken } from './helpers';

jest.setTimeout(300_000);

const MPEGURL = 'application/vnd.apple.mpegurl';

/** Port libre (3623 ou plus) pour l'API de ce test : ffprobe / ffmpeg lisent le HLS par HTTP. */
function freePort(from = 3623): Promise<number> {
  return new Promise((resolve) => {
    const probe = (port: number) => {
      const server = createServer();
      server.once('error', () => probe(port + 1));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(port)));
    };
    probe(from);
  });
}

// Asynchrone : l'API tourne dans ce même processus, un appel bloquant l'empêcherait de répondre à ffmpeg
const run = promisify(execFile);

const ff = (args: string[]) =>
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

/** Streaming HLS adaptatif : conversion, playlists signées, accès, rattrapage. */
describe('HLS : streaming adaptatif et audio léger (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let processor: MediaProcessorService;
  let storage: StorageService;
  let hls: HlsPlaylistService;
  let port: number;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-hls-test-'));
  const files = {
    audio: join(dir, 'predication.m4a'),
    video: join(dir, 'predication-720.mp4'),
    small: join(dir, 'predication-360.mp4'),
  };
  const mediaIds: string[] = [];
  const teachingIds: string[] = [];
  let pastor: string;
  let userId: string;
  let branchId: string;
  let orgId: string;

  /** GET d'une URL de l'API (chemin + requête) : texte brut ; la requête garde les en-têtes fournis. */
  async function getText(url: string, headers: Record<string, string> = {}) {
    const u = new URL(url);
    const res = await api()
      .get(u.pathname + u.search)
      .set(headers)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    return { res, text: (res.body as Buffer).toString('utf8') };
  }

  const upload = (path: string, kind: 'AUDIO' | 'VIDEO', type: string) =>
    api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', kind)
      .attach('file', path, { contentType: type });

  /** Envoie un fichier, attend la fin des conversions, publie un enseignement et renvoie son détail public. */
  async function publish(path: string, kind: 'AUDIO' | 'VIDEO', type: string) {
    const res = await upload(path, kind, type).expect(201);
    mediaIds.push(res.body.id);
    await processor.whenIdle();
    const teaching = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({ title: `HLS ${kind} ${Date.now()}`, mediaId: res.body.id })
      .expect(201);
    teachingIds.push(teaching.body.id);
    await api()
      .post(`/api/v1/teachings/${teaching.body.id}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);
    const detail = await api()
      .get(`/api/v1/catalog/teachings/${teaching.body.id}`)
      .expect(200);
    return {
      mediaId: res.body.id as string,
      teachingId: teaching.body.id as string,
      detail: detail.body,
    };
  }

  beforeAll(async () => {
    // Sources réelles et petites (lavfi) : voix simulée (bruit + tons), vidéo 720p, vidéo 360p
    ff([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=220:duration=25',
      '-f',
      'lavfi',
      '-i',
      'anoisesrc=color=pink:amplitude=0.2:duration=25',
      '-filter_complex',
      'amix=inputs=2',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      files.audio,
    ]);
    ff([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=25:duration=25',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=25',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      files.video,
    ]);
    ff([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=20',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=20',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      files.small,
    ]);

    port = await freePort();
    app = await createTestApp();
    await app.listen(port, '127.0.0.1');
    prisma = app.get(PrismaService);
    processor = app.get(MediaProcessorService);
    // Désactivé par défaut dans les tests e2e (setup-env.ts) : on l'active pour cette suite
    Object.assign(processor, { hlsEnabled: true });
    storage = app.get(StorageService);
    hls = app.get(HlsPlaylistService);
    // Les URL (playlists et segments locaux) contiennent PUBLIC_API_URL : on la pointe sur le port
    // de ce test, pour que ffprobe / ffmpeg lisent notre API et jamais celle du développement
    const publicUrl = `http://127.0.0.1:${port}`;
    Object.assign(hls, { apiUrl: publicUrl });
    Object.assign(storage.driver, { publicApiUrl: publicUrl });

    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `hls-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Hélène',
        lastName: 'Hls',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    userId =
      reg.body.user?.id ??
      (await api().get('/api/v1/auth/me').set(bearer(pastor))).body.id;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: 'Église HLS Test' })
      .expect(201);
    orgId = org.body.id;
    branchId = org.body.mainBranchId;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(await loginSuperAdmin(app)))
      .send({ status: 'VERIFIED' })
      .expect(200);
  });

  afterAll(async () => {
    // Données de test : fichiers, médias, enseignements, ministère et compte
    for (const id of mediaIds) {
      const m = await prisma.mediaFile.findUnique({
        where: { id },
        select: {
          hlsPrefix: true,
          originalPath: true,
          streamPath: true,
          videoPath: true,
          downloadPath: true,
          thumbnailPath: true,
          thumbnailSquarePath: true,
        },
      });
      if (!m) continue;
      if (m.hlsPrefix) await storage.deletePrefix(m.hlsPrefix);
      for (const k of [
        m.originalPath,
        m.streamPath,
        m.videoPath,
        m.downloadPath,
        m.thumbnailPath,
        m.thumbnailSquarePath,
      ]) {
        if (k) await storage.delete(k).catch(() => undefined);
      }
    }
    await prisma.teaching.deleteMany({ where: { id: { in: teachingIds } } });
    await prisma.mediaFile.deleteMany({ where: { organizationId: orgId } });
    await prisma.branchRole.deleteMany({ where: { branchId } });
    await prisma.branch.deleteMany({ where: { organizationId: orgId } });
    await prisma.auditLog.deleteMany({ where: { actorId: userId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.refreshToken.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('audio', () => {
    let detail: Record<string, any>;
    let mediaId: string;
    let master: string;

    beforeAll(async () => {
      const r = await publish(files.audio, 'AUDIO', 'audio/mp4');
      detail = r.detail;
      mediaId = r.mediaId;
    });

    it('produit les variantes légère et standard, le master et le fichier léger', async () => {
      const media = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: mediaId },
      });
      expect(media.hlsStatus).toBe(HlsStatus.READY);
      expect(media.hlsPrefix).toMatch(/\/hls\/$/);
      const variants = media.hlsVariants as {
        id: string;
        set: string;
        bitrate: number;
        sizeBytes: number;
        audioCodec: string;
      }[];
      expect(variants.map((v) => v.id)).toEqual(['light', 'standard']);
      expect(variants.every((v) => v.set === 'audio')).toBe(true);
      // Sans libfdk_aac (ffmpeg Ubuntu) le léger est de l'AAC-LC 48 kbps, sinon HE-AAC 32 kbps
      expect(['he-aac', 'aac-lc']).toContain(variants[0].audioCodec);
      expect(variants[0].bitrate).toBeLessThan(variants[1].bitrate);
      for (const key of [
        `${media.hlsPrefix}audio/master.m3u8`,
        `${media.hlsPrefix}audio/light.m3u8`,
        `${media.hlsPrefix}audio/standard.m3u8`,
        media.downloadPath!,
      ]) {
        expect(
          existsSync((storage.driver as LocalStorageDriver).pathFor(key)),
        ).toBe(true);
      }
      expect(Number(media.downloadSizeBytes)).toBe(
        statSync(
          (storage.driver as LocalStorageDriver).pathFor(media.downloadPath!),
        ).size,
      );
      expect(media.downloadPath).toMatch(/download\.m4a$/);
    });

    it('expose le contrat HLS sans changer les champs existants', async () => {
      expect(detail.hlsUrl).toMatch(
        /\/api\/v1\/hls\/[^/]+\/audio\/master\.m3u8$/,
      );
      expect(detail.audioHlsUrl).toBeNull();
      expect(detail.downloadUrl).toMatch(/\/api\/v1\/files\//);
      expect(detail.downloadSize).toBeGreaterThan(1000);
      expect(detail.hlsQualities.map((q: { id: string }) => q.id)).toEqual([
        'light',
        'standard',
      ]);
      // Champs existants : lien m4a toujours là et lisible, durée, type
      expect(detail.mediaKind).toBe('AUDIO');
      expect(detail.durationSec).toBe(25);
      expect(detail.videoUrl).toBeUndefined();
      const stream = await getText(detail.streamUrl);
      expect(stream.res.status).toBe(200);
      expect(stream.res.headers['content-type'] ?? '').toBeDefined();
      // Les listes n'ont pas les liens de lecture (comme avant)
      const list = await api()
        .get(`/api/v1/catalog/teachings?organizationId=${orgId}`)
        .expect(200);
      expect(list.body.items[0].streamUrl).toBeUndefined();
      expect(list.body.items[0].hlsUrl).toBeUndefined();
    });

    it('sert un master valide, en-têtes adaptés, et des variantes aux segments signés', async () => {
      const m = await getText(detail.hlsUrl);
      master = m.text;
      expect(m.res.status).toBe(200);
      expect(m.res.headers['content-type']).toContain(MPEGURL);
      expect(m.res.headers['cache-control']).toMatch(/max-age=\d+/);
      expect(master.startsWith('#EXTM3U')).toBe(true);
      const infs = master.match(/#EXT-X-STREAM-INF:[^\n]+/g)!;
      expect(infs).toHaveLength(2);
      for (const l of infs) {
        expect(l).toMatch(/BANDWIDTH=\d+/);
        expect(l).toMatch(/AVERAGE-BANDWIDTH=\d+/);
        expect(l).toMatch(/CODECS="mp4a\.40\.(2|5)"/);
        expect(l).not.toContain('RESOLUTION');
      }
      // Le plus léger d'abord
      const bw = infs.map((l) => Number(/[,:]BANDWIDTH=(\d+)/.exec(l)![1]));
      expect(bw[0]).toBeLessThan(bw[1]);

      const variantUrl = new URL('light.m3u8', detail.hlsUrl).toString();
      const v = await getText(variantUrl);
      expect(v.res.status).toBe(200);
      expect(v.res.headers['content-type']).toContain(MPEGURL);
      const uris = v.text.split('\n').filter((l) => l && !l.startsWith('#'));
      expect(uris.length).toBeGreaterThanOrEqual(4); // 25 s / 6 s
      for (const uri of uris)
        expect(uri).toMatch(
          /\/api\/v1\/files\/[^/]+\/[^/]+\?expires=\d+&signature=/,
        );
      expect(v.text).toMatch(/#EXT-X-MAP:URI="http[^"]*\/api\/v1\/files\//);
      expect(v.text).toContain('#EXT-X-ENDLIST');
      // Un segment signé se télécharge, un segment à la signature falsifiée est refusé
      const seg = await getText(uris[0]);
      expect(seg.res.status).toBe(200);
      expect((seg.res.body as Buffer).length).toBeGreaterThan(1000);
      const forged = uris[0].replace(/signature=.+$/, 'signature=faux');
      expect((await getText(forged)).res.status).toBe(403);
      // URL stables : même playlist (mêmes signatures) à chaque demande dans la fenêtre
      expect((await getText(variantUrl)).text).toBe(v.text);
    });

    it('compresse les playlists (gzip) quand le client le demande', async () => {
      const url = new URL('standard.m3u8', detail.hlsUrl);
      const res = await api()
        .get(url.pathname)
        .set('Accept-Encoding', 'gzip')
        .buffer(true)
        .parse((r, cb) => {
          const c: Buffer[] = [];
          r.on('data', (d: Buffer) => c.push(d));
          r.on('end', () => cb(null, Buffer.concat(c)));
        });
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.headers.vary).toContain('Accept-Encoding');
    });

    it("refuse l'accès sans jeton valide ou pour un média sans droit", async () => {
      const base = new URL(detail.hlsUrl);
      const token = base.pathname.split('/')[4];
      // Jeton falsifié, tronqué, expiré
      const [body, sig] = token.split('.');
      for (const bad of [
        `${body}.${sig.slice(0, -2)}xx`,
        body,
        'abc.def',
        `${Buffer.from(`${mediaId}.9999999999`).toString('base64url')}.${sig}`,
      ]) {
        await api().get(`/api/v1/hls/${bad}/audio/master.m3u8`).expect(403);
      }
      const expired = hls.issueToken(mediaId, Date.now() - 48 * 3600 * 1000);
      await api().get(`/api/v1/hls/${expired}/audio/master.m3u8`).expect(403);
      // Jeton valide, mais variante ou dossier inconnus / tentative de sortie du dossier
      await api().get(`/api/v1/hls/${token}/audio/inconnue.m3u8`).expect(404);
      await api().get(`/api/v1/hls/${token}/video/master.m3u8`).expect(404); // pas de vidéo pour un audio
      await api().get(`/api/v1/hls/${token}/autre/master.m3u8`).expect(404);
      await api()
        .get(`/api/v1/hls/${token}/audio/..%2Fmaster.m3u8`)
        .expect(404);
      // Jeton valide d'un média sans HLS prêt : introuvable
      const other = await prisma.mediaFile.create({
        data: {
          organizationId: orgId,
          kind: 'AUDIO',
          originalPath: `test/hls-${Date.now()}.mp3`,
          mimeType: 'audio/mpeg',
          sizeBytes: 10,
          status: 'READY',
        },
      });
      mediaIds.push(other.id);
      // Un enseignement non publié ne donne aucun lien (donc aucun jeton)
      const draft = await api()
        .post(`/api/v1/branches/${branchId}/teachings`)
        .set(bearer(pastor))
        .send({ title: 'Brouillon HLS', mediaId: other.id })
        .expect(201);
      teachingIds.push(draft.body.id);
      await api().get(`/api/v1/catalog/teachings/${draft.body.id}`).expect(404);
      await api()
        .get(`/api/v1/hls/${hls.issueToken(other.id)}/audio/master.m3u8`)
        .expect(404);
    });

    it("se lit vraiment : ffprobe et ffmpeg sur le master servi par l'API", async () => {
      const probe = (
        await run('ffprobe', [
          '-v',
          'error',
          '-allowed_extensions',
          'ALL',
          '-show_entries',
          'stream=codec_name,channels,sample_rate',
          '-of',
          'csv=p=0',
          detail.hlsUrl,
        ])
      ).stdout;
      expect(probe).toContain('aac');
      await run('ffmpeg', [
        '-v',
        'error',
        '-allowed_extensions',
        'ALL',
        '-i',
        detail.hlsUrl,
        '-t',
        '5',
        '-f',
        'null',
        '-',
      ]);
      const light = new URL('light.m3u8', detail.hlsUrl).toString();
      await run('ffmpeg', [
        '-v',
        'error',
        '-allowed_extensions',
        'ALL',
        '-i',
        light,
        '-f',
        'null',
        '-',
      ]);
    });

    it('le fichier léger hors-ligne est un m4a lisible', async () => {
      const { res } = await getText(detail.downloadUrl);
      expect(res.status).toBe(200);
      expect((res.body as Buffer).length).toBe(detail.downloadSize);
      const out = join(dir, 'dl.m4a');
      writeFileSync(out, res.body as Buffer);
      const probe = execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,channels:format=duration',
        '-of',
        'csv=p=0',
        out,
      ]).toString();
      expect(probe).toContain('aac');
      expect(probe).toContain('1');
    });
  });

  describe('vidéo', () => {
    let detail: Record<string, any>;
    let mediaId: string;

    beforeAll(async () => {
      const r = await publish(files.video, 'VIDEO', 'video/mp4');
      detail = r.detail;
      mediaId = r.mediaId;
    });

    it('produit 240p, 360p, 480p et 720p (source 720p), audio partagé dans chaque variante', async () => {
      const media = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: mediaId },
      });
      expect(media.hlsStatus).toBe(HlsStatus.READY);
      const variants = media.hlsVariants as {
        id: string;
        set: string;
        height: number | null;
        width: number | null;
        sizeBytes: number;
      }[];
      expect(variants.map((v) => v.id)).toEqual([
        '240p',
        '360p',
        '480p',
        '720p',
        'light',
        'standard',
      ]);
      expect(
        variants.filter((v) => v.set === 'video').map((v) => v.height),
      ).toEqual([240, 360, 480, 720]);
      expect(variants.find((v) => v.id === '720p')!.width).toBe(1280);
      expect(media.hlsAudioMasterPath).toMatch(/\/audio\/master\.m3u8$/);
      expect(media.downloadPath).toMatch(/download\.mp4$/);
    });

    it('expose hlsUrl (vidéo), audioHlsUrl (audio seul) et le MP4 360p hors-ligne ; champs MP4 inchangés', async () => {
      expect(detail.hlsUrl).toMatch(/\/video\/master\.m3u8$/);
      expect(detail.audioHlsUrl).toMatch(/\/audio\/master\.m3u8$/);
      expect(detail.hlsQualities).toHaveLength(6);
      expect(detail.downloadSize).toBeGreaterThan(1000);
      expect(new URL(detail.videoUrl).pathname).toMatch(/\/api\/v1\/files\//);
      expect(new URL(detail.streamUrl).pathname).toMatch(/\/api\/v1\/files\//);
      expect((await getText(detail.videoUrl)).res.status).toBe(200);
      // Hors-ligne : MP4 360p
      const dl = await getText(detail.downloadUrl);
      const out = join(dir, 'dl.mp4');
      writeFileSync(out, dl.res.body as Buffer);
      const h = execFileSync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=height',
        '-of',
        'csv=p=0',
        out,
      ])
        .toString()
        .trim();
      expect(Number(h)).toBe(360);
    });

    it('master vidéo valide : BANDWIDTH et RESOLUTION corrects, images clés alignées sur 6 s', async () => {
      const { text } = await getText(detail.hlsUrl);
      const infs = text.match(/#EXT-X-STREAM-INF:[^\n]+/g)!;
      expect(infs).toHaveLength(4);
      const resolutions = infs.map((l) => /RESOLUTION=(\d+x\d+)/.exec(l)![1]);
      expect(resolutions).toEqual([
        '426x240',
        '640x360',
        '854x480',
        '1280x720',
      ]);
      for (const l of infs) {
        expect(l).toMatch(/BANDWIDTH=\d+/);
        expect(l).toMatch(/FRAME-RATE=25\.000/);
        expect(l).toMatch(/CODECS="avc1\.4d401f,mp4a\.40\.2"/);
      }
      const bw = infs.map((l) => Number(/[,:]BANDWIDTH=(\d+)/.exec(l)![1]));
      expect([...bw].sort((a, b) => a - b)).toEqual(bw);
      // Le BANDWIDTH ne dépasse pas le plafond maxrate + audio (+ marge de conteneur)
      expect(bw[0]).toBeLessThan(400_000);
      expect(bw[3]).toBeLessThan(2_000_000);
      // Segments de 6 s (image clé à chaque segment)
      const v = await getText(new URL('360p.m3u8', detail.hlsUrl).toString());
      const durations = [...v.text.matchAll(/#EXTINF:([\d.]+)/g)].map((m) =>
        Number(m[1]),
      );
      expect(durations.length).toBe(5);
      for (const d of durations.slice(0, -1)) expect(d).toBeCloseTo(6, 0);
    });

    it("se lit vraiment : ffprobe et ffmpeg sur les masters vidéo et audio servis par l'API", async () => {
      const probe = (
        await run('ffprobe', [
          '-v',
          'error',
          '-allowed_extensions',
          'ALL',
          '-show_entries',
          'stream=codec_name,width,height',
          '-of',
          'csv=p=0',
          detail.hlsUrl,
        ])
      ).stdout;
      expect(probe).toContain('h264');
      expect(probe).toContain('aac');
      await run('ffmpeg', [
        '-v',
        'error',
        '-allowed_extensions',
        'ALL',
        '-i',
        detail.hlsUrl,
        '-t',
        '5',
        '-f',
        'null',
        '-',
      ]);
      await run('ffmpeg', [
        '-v',
        'error',
        '-allowed_extensions',
        'ALL',
        '-i',
        detail.audioHlsUrl,
        '-t',
        '5',
        '-f',
        'null',
        '-',
      ]);
    });

    it("une source 360p n'a pas de variantes 480p ni 720p", async () => {
      const r = await publish(files.small, 'VIDEO', 'video/mp4');
      expect(
        r.detail.hlsQualities
          .filter((q: { type: string }) => q.type === 'video')
          .map((q: { id: string }) => q.id),
      ).toEqual(['240p', '360p']);
      const { text } = await getText(r.detail.hlsUrl);
      expect(text.match(/RESOLUTION=\d+x\d+/g)).toEqual([
        'RESOLUTION=426x240',
        'RESOLUTION=640x360',
      ]);
      expect(text).toMatch(/FRAME-RATE=30\.000/);
    });
  });

  describe('rattrapage des anciens messages', () => {
    const ids: string[] = [];

    /** Remet un média converti dans l'état d'un ancien message (MP4 / m4a seuls). */
    async function makeLegacy(id: string) {
      const m = await prisma.mediaFile.findUniqueOrThrow({ where: { id } });
      if (m.hlsPrefix) await storage.deletePrefix(m.hlsPrefix);
      if (m.downloadPath) await storage.delete(m.downloadPath);
      await prisma.mediaFile.update({
        where: { id },
        data: {
          hlsStatus: null,
          hlsPrefix: null,
          hlsMasterPath: null,
          hlsAudioMasterPath: null,
          hlsVariants: undefined,
          hlsSizeBytes: null,
          hlsReadyAt: null,
          downloadPath: null,
          downloadSizeBytes: null,
        },
      });
    }

    beforeAll(async () => {
      for (let i = 0; i < 3; i++) {
        const res = await upload(files.audio, 'AUDIO', 'audio/mp4').expect(201);
        ids.push(res.body.id);
        mediaIds.push(res.body.id);
      }
      await processor.whenIdle();
      for (const id of ids) await makeLegacy(id);
    });

    it('converti un par un, reprend après interruption et ne refait pas ce qui est prêt', async () => {
      const log: string[] = [];
      let stop = false;
      // 1re exécution : interrompue après le premier média
      const first = await backfillHls(
        prisma,
        async (id) => {
          await processor.enqueueHls(id);
          stop = true;
        },
        (m) => log.push(m),
        { mediaIds: ids, shouldStop: () => stop },
      );
      expect(first.converted).toBe(1);
      const afterFirst = await prisma.mediaFile.findMany({
        where: { id: { in: ids } },
        select: { id: true, hlsStatus: true, hlsReadyAt: true },
      });
      expect(
        afterFirst.filter((m) => m.hlsStatus === HlsStatus.READY),
      ).toHaveLength(1);
      const done = afterFirst.find((m) => m.hlsStatus === HlsStatus.READY)!;

      // Un média resté « en cours » après un arrêt brutal est repris
      const crashed = afterFirst.find((m) => m.hlsStatus === null)!;
      await prisma.mediaFile.update({
        where: { id: crashed.id },
        data: { hlsStatus: HlsStatus.PROCESSING },
      });

      // 2e exécution : termine le reste, sans toucher au premier
      const second = await backfillHls(
        prisma,
        (id) => processor.enqueueHls(id),
        (m) => log.push(m),
        { mediaIds: ids },
      );
      expect(second.converted).toBe(2);
      expect(second.failed).toBe(0);
      const final = await prisma.mediaFile.findMany({
        where: { id: { in: ids } },
        select: { id: true, hlsStatus: true, hlsReadyAt: true },
      });
      expect(final.every((m) => m.hlsStatus === HlsStatus.READY)).toBe(true);
      expect(final.find((m) => m.id === done.id)!.hlsReadyAt).toEqual(
        done.hlsReadyAt,
      );

      // 3e exécution : rien à faire
      const third = await backfillHls(
        prisma,
        (id) => processor.enqueueHls(id),
        () => undefined,
        { mediaIds: ids },
      );
      expect(third).toEqual({ converted: 0, failed: 0 });
    });

    it("un média illisible échoue sans bloquer les suivants et n'est retenté que sur demande", async () => {
      const [bad, good] = ids;
      await makeLegacy(bad);
      await makeLegacy(good);
      const original = (
        await prisma.mediaFile.findUniqueOrThrow({ where: { id: bad } })
      ).originalPath;
      const path = (storage.driver as LocalStorageDriver).pathFor(original);
      const backup = readFileSync(path);
      writeFileSync(path, 'pas un fichier audio');
      const run = (retryFailed = false) =>
        backfillHls(
          prisma,
          (id) => processor.enqueueHls(id),
          () => undefined,
          { mediaIds: [bad, good], retryFailed },
        );
      expect(await run()).toEqual({ converted: 1, failed: 1 });
      const failed = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: bad },
      });
      expect(failed.hlsStatus).toBe(HlsStatus.FAILED);
      expect(failed.status).toBe('READY'); // le message reste publiable et lisible en MP4
      // Sans --retry-failed : pas retenté
      expect(await run()).toEqual({ converted: 0, failed: 0 });
      // Avec : réparé puis converti
      writeFileSync(path, backup);
      expect(await run(true)).toEqual({ converted: 1, failed: 0 });
    });

    it('la suppression du média efface aussi les fichiers HLS', async () => {
      const id = ids[2];
      const m = await prisma.mediaFile.findUniqueOrThrow({ where: { id } });
      expect(m.hlsPrefix).toBeTruthy();
      const hlsDir = (storage.driver as LocalStorageDriver).pathFor(
        m.hlsPrefix!.replace(/\/$/, ''),
      );
      expect(existsSync(hlsDir)).toBe(true);
      await api().delete(`/api/v1/media/${id}`).set(bearer(pastor)).expect(204);
      expect(existsSync(hlsDir)).toBe(false);
      expect(
        existsSync(
          (storage.driver as LocalStorageDriver).pathFor(m.downloadPath!),
        ),
      ).toBe(false);
    });
  });
});

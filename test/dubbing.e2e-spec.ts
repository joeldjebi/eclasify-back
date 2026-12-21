import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import {
  AI_VOICE_ENGINE,
  KokoroVoiceEngine,
  TTS_SAMPLE_RATE,
} from '../src/dubbing/ai-voice';
import { DubbingError } from '../src/dubbing/dubbing-error';
import {
  DUBBING_ENGINE,
  DubbingEngine,
  DubRenderInput,
  FfmpegDubbingEngine,
} from '../src/dubbing/dubbing-engine';
import { DubbingService } from '../src/dubbing/dubbing.service';
import { HlsPlaylistService } from '../src/media/hls/hls-playlist.service';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { LocalStorageDriver } from '../src/storage/local-storage.driver';
import { StorageService } from '../src/storage/storage.service';
import { loginSuperAdmin, loginWithOtp, randomCiPhone } from './helpers';

jest.setTimeout(300_000);

const run = promisify(execFile);
const ff = (args: string[]) =>
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

function freePort(from = 3723): Promise<number> {
  return new Promise((resolve) => {
    const probe = (port: number) => {
      const server = createServer();
      server.once('error', () => probe(port + 1));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(port)));
    };
    probe(from);
  });
}

/** Vrai moteur ffmpeg, avec un frein (tenir un traitement en cours) et des pannes à la demande. */
class GatedEngine implements DubbingEngine {
  available = true;
  hold: Promise<void> | null = null;
  failWith: Error | null = null;
  calls: DubRenderInput[] = [];
  constructor(private readonly inner: DubbingEngine) {}
  isAvailable() {
    return this.available ? this.inner.isAvailable() : Promise.resolve(false);
  }
  async render(input: DubRenderInput) {
    this.calls.push(input);
    if (this.hold) await this.hold;
    if (this.failWith) {
      const error = this.failWith;
      this.failWith = null;
      throw error;
    }
    return this.inner.render(input);
  }
}
let engine: GatedEngine;

/** Faux Kokoro : un son par phrase (0,25 s par mot, 3 s au plus), écrit comme le vrai script. */
const ttsCalls: Array<{ lang: string; voices: [string, number][] }> = [];
const fakeTts = (input: string) => {
  const req = JSON.parse(input) as {
    lang: string;
    voices: [string, number][];
    out: string;
    texts: string[];
  };
  ttsCalls.push({ lang: req.lang, voices: req.voices });
  const items = req.texts.map((text, i) => {
    if (!text.trim()) return { file: null, seconds: 0 };
    const seconds = Math.min(3, 0.25 * text.split(/\s+/).length);
    const n = Math.round(seconds * TTS_SAMPLE_RATE);
    const buf = Buffer.alloc(n * 2);
    for (let k = 0; k < n; k++) {
      buf.writeInt16LE(
        Math.round(8000 * Math.sin((2 * Math.PI * 220 * k) / TTS_SAMPLE_RATE)),
        k * 2,
      );
    }
    const file = join(req.out, `${i}.pcm`);
    writeFileSync(file, buf);
    return { file, seconds: n / TTS_SAMPLE_RATE };
  });
  return Promise.resolve({
    code: 0,
    stdout: JSON.stringify({ items }),
    stderr: '',
  });
};

describe('Doublage humain (e2e, ffmpeg réel)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: StorageService;
  let hls: HlsPlaylistService;
  let processor: MediaProcessorService;
  let service: DubbingService;
  let port: number;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const tag = `Dub${Date.now()}`;
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-dub-test-'));
  const files = {
    video: join(dir, 'message.mp4'),
    audio: join(dir, 'message.m4a'),
    voice: join(dir, 'voix-en.m4a'),
    longVoice: join(dir, 'voix-longue.m4a'),
  };
  let pastor: string;
  let pastorId: string;
  let stranger: string;
  let orgId: string;
  let branchId: string;
  let teachingV: string; // vidéo fr
  let mediaV: string;
  let teachingA: string; // audio fr
  let mediaA: string;
  const mediaIds: string[] = [];
  let sourceId: string; // enregistrement de doublage envoyé

  async function getText(url: string) {
    const u = new URL(url);
    const res = await api()
      .get(u.pathname + u.search)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    return { res, text: (res.body as Buffer).toString('utf8') };
  }

  const upload = (
    path: string,
    kind: string,
    extra: Record<string, string> = {},
  ) => {
    const req = api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', kind);
    for (const [k, v] of Object.entries(extra)) req.field(k, v);
    return req.attach('file', path, {
      contentType: path.endsWith('mp4') ? 'video/mp4' : 'audio/mp4',
    });
  };

  /** Envoie un enregistrement de doublage et attend sa fin de traitement. */
  const uploadVoice = async (path: string) => {
    const res = await upload(path, 'AUDIO', { purpose: 'DUBBING' }).expect(201);
    mediaIds.push(res.body.id);
    await processor.whenIdle();
    return res.body.id as string;
  };

  /** Publie un message (HLS prêt) : envoi réel, conversion réelle, enseignement publié. */
  const publishMessage = async (
    path: string,
    kind: 'AUDIO' | 'VIDEO',
    language = 'fr',
  ) => {
    const res = await upload(path, kind).expect(201);
    mediaIds.push(res.body.id);
    await processor.whenIdle();
    const t = await prisma.teaching.create({
      data: {
        branchId,
        preacherId: pastorId,
        createdById: pastorId,
        title: `${tag} ${kind} ${language}`,
        language,
        bibleReferences: [],
        mediaId: res.body.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
      },
    });
    return { teachingId: t.id, mediaId: res.body.id as string };
  };

  const dubs = (id: string, suffix = '') =>
    `/api/v1/teachings/${id}/dubs${suffix}`;
  const probeJson = async (url: string, entries: string) =>
    JSON.parse(
      (
        await run('ffprobe', [
          '-v',
          'error',
          '-allowed_extensions',
          'ALL',
          '-show_entries',
          entries,
          '-of',
          'json',
          url,
        ])
      ).stdout,
    ) as {
      streams: Array<{ codec_type: string; tags?: { language?: string } }>;
      format: { duration: string };
    };

  /** Attend la fin du traitement en cours (la boucle de la file). */
  const settle = () => service.runPending();

  beforeAll(async () => {
    ff([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=25:duration=14',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=14',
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
      'sine=frequency=330:duration=14',
      '-c:a',
      'aac',
      files.audio,
    ]);
    // Voix de l'interprète : 13 s (la vidéo en fait 14)
    ff([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=13',
      '-c:a',
      'aac',
      files.voice,
    ]);
    ff([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=40',
      '-c:a',
      'aac',
      files.longVoice,
    ]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DUBBING_ENGINE)
      .useFactory({
        factory: (s: StorageService, c: ConfigService) => {
          engine = new GatedEngine(new FfmpegDubbingEngine(s, c as never));
          return engine;
        },
        inject: [StorageService, ConfigService],
      })
      .overrideProvider(AI_VOICE_ENGINE)
      .useFactory({
        factory: (c: ConfigService) =>
          new KokoroVoiceEngine(c as never, fakeTts),
        inject: [ConfigService],
      })
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    port = await freePort();
    await app.listen(port, '127.0.0.1');
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);
    hls = app.get(HlsPlaylistService);
    processor = app.get(MediaProcessorService);
    service = app.get(DubbingService);
    Object.assign(processor, { hlsEnabled: true });
    const publicUrl = `http://127.0.0.1:${port}`;
    Object.assign(hls, { apiUrl: publicUrl });
    Object.assign(storage.driver, { publicApiUrl: publicUrl });

    const superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    stranger = await loginWithOtp(app, randomCiPhone());
    pastorId = (await api().get('/api/v1/auth/me').set(bearer(pastor))).body
      .id as string;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `${tag} Église` })
      .expect(201);
    orgId = org.body.id;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(superAdmin))
      .send({ status: 'VERIFIED' })
      .expect(200);
    branchId = (
      await api().get(`/api/v1/organizations/${orgId}`).set(bearer(pastor))
    ).body.mainBranchId as string;

    ({ teachingId: teachingV, mediaId: mediaV } = await publishMessage(
      files.video,
      'VIDEO',
    ));
    ({ teachingId: teachingA, mediaId: mediaA } = await publishMessage(
      files.audio,
      'AUDIO',
    ));
  });

  afterAll(async () => {
    for (const id of [...mediaIds]) {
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
    await prisma.teaching.deleteMany({ where: { branchId } });
    await prisma.mediaFile.deleteMany({ where: { organizationId: orgId } });
    await prisma.branchRole.deleteMany({ where: { branchId } });
    await prisma.branch.deleteMany({ where: { organizationId: orgId } });
    await prisma.auditLog.deleteMany({ where: { actorId: pastorId } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('avant doublage : fonction active, aucune piste, un seul audioTrack (l’original)', async () => {
    const res = await api()
      .get(dubs(teachingV))
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toEqual({
      enabled: true,
      originalLanguage: 'fr',
      mediaDurationSec: 14,
      auto: {
        enabled: true,
        autoPublish: true,
        voices: ['male', 'female'],
        language: 'en',
        subtitlesReady: false,
      },
      tracks: [],
    });
    const detail = (
      await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
    ).body;
    expect(detail.audioTracks).toEqual([
      expect.objectContaining({
        language: 'fr',
        label: 'Français',
        original: true,
        dubbed: false,
        hlsUrl: detail.hlsUrl,
        audioHlsUrl: detail.audioHlsUrl,
      }),
    ]);
    expect(detail.hlsUrl).toMatch(/\/video\/master\.m3u8$/);
  });

  it('droits : 401 sans compte, 403 pour un inconnu, lecture comme écriture', async () => {
    await api().get(dubs(teachingV)).expect(401);
    await api().get(dubs(teachingV)).set(bearer(stranger)).expect(403);
    await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(stranger))
      .send({ mediaId: '2f0f0c9e-4f3e-4a73-8a77-0a6a1d7a9d11' })
      .expect(403);
    await api()
      .delete(dubs(teachingV, '/en'))
      .set(bearer(stranger))
      .expect(403);
  });

  it('PUT : refus clairs (langue, corps, enregistrement, durée)', async () => {
    await api()
      .put(dubs(teachingV, '/de'))
      .set(bearer(pastor))
      .send({ mediaId: '2f0f0c9e-4f3e-4a73-8a77-0a6a1d7a9d11' })
      .expect(404);
    const originalLang = await api()
      .put(dubs(teachingV, '/fr'))
      .set(bearer(pastor))
      .send({ mediaId: '2f0f0c9e-4f3e-4a73-8a77-0a6a1d7a9d11' })
      .expect(400);
    expect(originalLang.body.message).toMatch(/autre langue/);
    await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(pastor))
      .send({ mediaId: 'pas-un-uuid' })
      .expect(400);
    await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(pastor))
      .send({
        mediaId: '2f0f0c9e-4f3e-4a73-8a77-0a6a1d7a9d11',
        offsetMs: 40000,
      })
      .expect(400);
    // Fichier inconnu, ou fichier qui n'est pas un enregistrement de doublage (le message lui-même)
    await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(pastor))
      .send({ mediaId: '2f0f0c9e-4f3e-4a73-8a77-0a6a1d7a9d11' })
      .expect(400);
    await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(pastor))
      .send({ mediaId: mediaV })
      .expect(400);
    // Un doublage est un fichier audio
    await upload(files.video, 'VIDEO', { purpose: 'DUBBING' }).expect(400);
    // Durée trop différente (40 s pour un message de 14 s)
    const longId = await uploadVoice(files.longVoice);
    const tooLong = await api()
      .put(dubs(teachingV, '/en'))
      .set(bearer(pastor))
      .send({ mediaId: longId })
      .expect(400);
    expect(tooLong.body.message).toMatch(/trop différente/);
    await api()
      .get(dubs(teachingV))
      .set(bearer(pastor))
      .expect((r) => expect(r.body.tracks).toEqual([]));
    // L'enregistrement n'apparaît pas dans la médiathèque
    const library = await api()
      .get(`/api/v1/organizations/${orgId}/media`)
      .set(bearer(pastor))
      .expect(200);
    expect(
      (library.body.items as { id: string }[]).some((m) => m.id === longId),
    ).toBe(false);
    await api()
      .delete(`/api/v1/media/${longId}`)
      .set(bearer(pastor))
      .expect(403);
  });

  describe('vidéo : de l’envoi à la lecture', () => {
    let originalMasterBefore: string;
    let detailBefore: Record<string, any>;

    it('PUT : traitement en cours (409 partout), puis piste prête et publiée', async () => {
      detailBefore = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      originalMasterBefore = (await getText(detailBefore.hlsUrl)).text;
      sourceId = await uploadVoice(files.voice);

      let release!: () => void;
      engine.hold = new Promise<void>((r) => (release = r));
      const put = await api()
        .put(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ mediaId: sourceId })
        .expect(200);
      expect(put.body.tracks).toEqual([
        expect.objectContaining({
          language: 'en',
          source: 'HUMAN',
          status: 'PROCESSING',
          error: null,
          published: true,
          offsetMs: 0,
          previewUrl: null,
        }),
      ]);
      // Une seule piste en traitement par langue
      await api()
        .put(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ mediaId: sourceId })
        .expect(409);
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 500 })
        .expect(409);
      await api()
        .post(dubs(teachingV, '/en/unpublish'))
        .set(bearer(pastor))
        .expect(409);
      await api()
        .delete(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .expect(409);
      // Pas encore visible du public
      const during = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      expect(during.audioTracks).toHaveLength(1);

      release();
      engine.hold = null;
      await settle();
      const done = await api()
        .get(dubs(teachingV))
        .set(bearer(pastor))
        .expect(200);
      const track = done.body.tracks[0];
      expect(track).toMatchObject({
        language: 'en',
        source: 'HUMAN',
        status: 'READY',
        error: null,
        published: true,
        durationSec: 13,
        offsetMs: 0,
      });
      expect(track.previewUrl).toMatch(/\/hls\/.+\/en-video\/master\.m3u8$/);
      expect(typeof track.updatedAt).toBe('string');
    });

    it('le détail public : audioTracks (original en premier, inchangé) et anciens champs intacts', async () => {
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      expect(detail.audioTracks).toHaveLength(2);
      expect(detail.audioTracks[0]).toMatchObject({
        language: 'fr',
        label: 'Français',
        original: true,
        dubbed: false,
        audioHlsUrl: detail.audioHlsUrl,
      });
      expect(new URL(detail.audioTracks[0].hlsUrl).pathname).toBe(
        new URL(detail.hlsUrl).pathname,
      );
      expect(detail.audioTracks[1]).toMatchObject({
        language: 'en',
        label: 'English',
        original: false,
        dubbed: true,
      });
      expect(detail.audioTracks[1].hlsUrl).toMatch(/\/en-video\/master\.m3u8$/);
      expect(detail.audioTracks[1].audioHlsUrl).toMatch(
        /\/en-audio\/master\.m3u8$/,
      );
      // Version originale : mêmes champs et même master qu'avant le doublage
      for (const k of ['downloadSize', 'hlsQualities']) {
        expect(detail[k]).toEqual(detailBefore[k]);
      }
      // URL signées : mêmes fichiers (la signature change avec l'heure)
      for (const k of ['streamUrl', 'videoUrl', 'downloadUrl']) {
        expect(new URL(detail[k]).pathname).toBe(
          new URL(detailBefore[k]).pathname,
        );
      }
      expect(new URL(detail.hlsUrl).pathname).toBe(
        new URL(detailBefore.hlsUrl).pathname,
      );
      expect((await getText(detail.hlsUrl)).text).toBe(originalMasterBefore);
      expect(originalMasterBefore).not.toContain('EXT-X-MEDIA');
    });

    it('le master doublé ne propose que la langue demandée et se lit vraiment (ffprobe)', async () => {
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      const url = detail.audioTracks[1].hlsUrl as string;
      const { res, text } = await getText(url);
      expect(res.status).toBe(200);
      const media = text
        .split('\n')
        .filter((l) => l.startsWith('#EXT-X-MEDIA'));
      expect(media).toHaveLength(1);
      expect(media[0]).toContain('LANGUAGE="en"');
      expect(media[0]).toContain('DEFAULT=YES');
      expect(media[0]).toContain('AUTOSELECT=YES');
      expect(text).not.toContain('LANGUAGE="fr"');
      expect(text).toMatch(/AUDIO="dub"/);
      // Variantes (images sans son) : segments signés
      expect(text).toMatch(/^silent-240p\.m3u8$/m);
      const v = await getText(new URL('silent-240p.m3u8', url).toString());
      expect(v.res.status).toBe(200);
      expect(v.text).toMatch(/^http.*seg_00000\.m4s/m);
      const a = await getText(new URL('audio.m3u8', url).toString());
      expect(a.text).toMatch(/^http.*seg_00000\.m4s/m);
      // Lecture réelle
      const probe = await probeJson(
        url,
        'stream=codec_type:stream_tags=language:format=duration',
      );
      const audio = probe.streams.filter((s) => s.codec_type === 'audio');
      expect(audio.length).toBeGreaterThan(0);
      expect(audio.every((s) => s.tags?.language === 'en')).toBe(true);
      expect(probe.streams.some((s) => s.codec_type === 'video')).toBe(true);
      expect(Math.abs(Number(probe.format.duration) - 14)).toBeLessThan(0.6);
      await run('ffmpeg', [
        '-v',
        'error',
        '-allowed_extensions',
        'ALL',
        '-i',
        url,
        '-map',
        '0:v:1',
        '-map',
        '0:a:0',
        '-f',
        'null',
        '-',
      ]);
      // Variante directe (`{id}.m3u8`, comme le fait video_player) : master à UNE variante
      const rung = await getText(new URL('240p.m3u8', url).toString());
      expect(rung.res.status).toBe(200);
      expect(rung.text.match(/^#EXT-X-STREAM-INF/gm)).toHaveLength(1);
      expect(rung.text.match(/^#EXT-X-MEDIA/gm)).toHaveLength(1);
      expect(rung.text).toMatch(/^silent-240p\.m3u8$/m);
      expect(rung.text).toContain('DEFAULT=YES,AUTOSELECT=YES');
      expect(rung.text).toContain('LANGUAGE="en"');
      expect(
        (await getText(new URL('silent-240p.m3u8', url).toString())).res.status,
      ).toBe(200);
      const rungProbe = await probeJson(
        new URL('240p.m3u8', url).toString(),
        'stream=codec_type:stream_tags=language:format=duration',
      );
      const rungAudio = rungProbe.streams.filter(
        (s) => s.codec_type === 'audio',
      );
      expect(rungAudio).toHaveLength(1);
      expect(rungAudio[0].tags?.language).toBe('en');
      expect(
        rungProbe.streams.filter((s) => s.codec_type === 'video'),
      ).toHaveLength(1);
      expect(Math.abs(Number(rungProbe.format.duration) - 14)).toBeLessThan(
        0.6,
      );
      // Master audio seul : légère et standard
      const am = await getText(detail.audioTracks[1].audioHlsUrl);
      expect(am.text).toMatch(/light\.m3u8/);
      expect(am.text).toMatch(/standard\.m3u8/);
    });

    it('la piste non publiée n’est lisible qu’avec le lien d’aperçu de l’église', async () => {
      const res = await api()
        .post(dubs(teachingV, '/en/unpublish'))
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.tracks[0].published).toBe(false);
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      expect(detail.audioTracks).toHaveLength(1);
      const publicUrl = hls.dubUrl(mediaV, 'en', 'video'); // jeton public (ex : ancien lien)
      expect((await getText(publicUrl)).res.status).toBe(404);
      const preview = res.body.tracks[0].previewUrl as string;
      expect((await getText(preview)).res.status).toBe(200);
      // Aperçu : la variante directe et l'image sans son fonctionnent aussi
      for (const f of ['240p.m3u8', 'silent-240p.m3u8']) {
        expect((await getText(new URL(f, preview).toString())).res.status).toBe(
          200,
        );
        expect(
          (await getText(new URL(f, publicUrl).toString())).res.status,
        ).toBe(404);
      }
      await api()
        .post(dubs(teachingV, '/en/publish'))
        .set(bearer(pastor))
        .expect(200)
        .expect((r) => expect(r.body.tracks[0].published).toBe(true));
      expect((await getText(publicUrl)).res.status).toBe(200);
    });

    it('téléchargement hors ligne : language renvoie la version doublée, sinon l’original', async () => {
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      const dl = (language?: string, deviceId = `dev-1-${tag}`) =>
        api()
          .post(`/api/v1/catalog/teachings/${teachingV}/downloads`)
          .send({ deviceId, ...(language ? { language } : {}) });
      // Sans langue : réponse inchangée
      await dl().expect(200).expect({ counted: true, downloadCount: 1 });
      const en = await dl('en', `dev-2-${tag}`).expect(200);
      expect(en.body).toMatchObject({ counted: true, language: 'en' });
      const dubFile = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV },
      });
      expect(dubFile.downloadPath).toMatch(/\/dub\/en\/v1\/download\.mp4$/);
      expect(en.body.downloadUrl).toContain(
        Buffer.from(dubFile.downloadPath!).toString('base64url'),
      );
      expect(en.body.downloadSize).toBeGreaterThan(0);
      const fr = await dl('fr', `dev-3-${tag}`).expect(200);
      expect(fr.body).toMatchObject({ language: 'fr' });
      expect(fr.body.downloadSize).toBe(detail.downloadSize);
      expect(detail.audioTracks[1].downloadSize).toBe(en.body.downloadSize);
      await dl('de').expect(400);
      // Le fichier doublé est lisible (image + voix) et dure comme le message
      const file = await getText(en.body.downloadUrl);
      const out = join(dir, 'dl-en.mp4');
      writeFileSync(out, file.res.body as Buffer);
      const probe = await probeJson(out, 'stream=codec_type:format=duration');
      expect(probe.streams.map((s) => s.codec_type).sort()).toEqual([
        'audio',
        'video',
      ]);
      expect(Math.abs(Number(probe.format.duration) - 14)).toBeLessThan(0.6);
    });

    it('PATCH : nouveau décalage, retraitement, nouvelle version des fichiers', async () => {
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 40000 })
        .expect(400);
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({})
        .expect(400);
      await api()
        .patch(dubs(teachingV, '/fr'))
        .set(bearer(pastor))
        .send({ offsetMs: 100 })
        .expect(404);
      const before = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV },
      });
      const patched = await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 1500 })
        .expect(200);
      expect(patched.body.tracks[0].offsetMs).toBe(1500);
      await settle();
      const after = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV },
      });
      expect(after).toMatchObject({
        status: 'READY',
        offsetMs: 1500,
        version: 2,
      });
      expect(after.published).toBe(true);
      const driver = storage.driver as LocalStorageDriver;
      expect(existsSync(driver.pathFor(after.storagePrefix!))).toBe(true);
      expect(existsSync(driver.pathFor(before.storagePrefix!))).toBe(false);
      // Les images sans son ne sont pas refaites
      expect(engine.calls.at(-1)!.media.silentVariants).not.toBeNull();
      // 1,5 s de silence au début de la voix
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      const std = new URL('standard.m3u8', detail.audioTracks[1].audioHlsUrl);
      const { stderr } = await run('ffmpeg', [
        '-hide_banner',
        '-allowed_extensions',
        'ALL',
        '-i',
        std.toString(),
        '-af',
        'silencedetect=n=-50dB:d=0.5',
        '-f',
        'null',
        '-',
      ]);
      expect(stderr).toMatch(/silence_end: 1\.[45]/);
    });

    it('échec : message lisible (fr/en), republier impossible, PATCH relance', async () => {
      engine.failWith = new DubbingError(
        'Le test a échoué volontairement.',
        false,
      );
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 0 })
        .expect(200);
      await settle();
      const failed = await api()
        .get(dubs(teachingV))
        .set(bearer(pastor))
        .expect(200);
      expect(failed.body.tracks[0]).toMatchObject({
        status: 'FAILED',
        error: 'Le test a échoué volontairement.',
        previewUrl: null,
      });
      // Le public ne voit plus la piste
      expect(
        (await api().get(`/api/v1/catalog/teachings/${teachingV}`)).body
          .audioTracks,
      ).toHaveLength(1);
      const en = await api()
        .get(dubs(teachingV))
        .set(bearer(pastor))
        .set('Accept-Language', 'en')
        .expect(200);
      expect(en.body.tracks[0].error).not.toMatch(/volontairement/);
      await api()
        .post(dubs(teachingV, '/en/publish'))
        .set(bearer(pastor))
        .expect(400);
      // Panne passagère : nouvel essai différé, la piste reste « en cours »
      engine.failWith = new Error('ffmpeg a planté');
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 0 })
        .expect(200);
      await settle();
      const retry = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV },
      });
      expect(retry).toMatchObject({ status: 'PROCESSING', attempts: 1 });
      expect(retry.runAfter.getTime()).toBeGreaterThan(Date.now());
      expect(retry.error).toMatch(/échoué/);
      // Reprise (après redémarrage ou nouvel essai échu) : la file la retraite
      await prisma.dubTrack.update({
        where: { id: retry.id },
        data: { runAfter: new Date() },
      });
      await settle();
      await api()
        .get(dubs(teachingV))
        .set(bearer(pastor))
        .expect((r) => expect(r.body.tracks[0].status).toBe('READY'));
    });

    it('fonction indisponible : enabled=false et refus 503', async () => {
      engine.available = false;
      try {
        await api()
          .get(dubs(teachingV))
          .set(bearer(pastor))
          .expect(200)
          .expect((r) => expect(r.body.enabled).toBe(false));
        await api()
          .put(dubs(teachingV, '/en'))
          .set(bearer(pastor))
          .send({ mediaId: sourceId })
          .expect(503);
      } finally {
        engine.available = true;
      }
    });

    it('DELETE : piste, fichiers, enregistrement et images sans son supprimés', async () => {
      const track = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV },
      });
      const media = await prisma.mediaFile.findUniqueOrThrow({
        where: { id: mediaV },
      });
      expect(media.silentVariants).not.toBeNull();
      const driver = storage.driver as LocalStorageDriver;
      const res = await api()
        .delete(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .expect(200);
      expect(res.body.tracks).toEqual([]);
      expect(existsSync(driver.pathFor(track.storagePrefix!))).toBe(false);
      expect(existsSync(driver.pathFor(`${media.hlsPrefix}silent`))).toBe(
        false,
      );
      expect(
        (await prisma.mediaFile.findUniqueOrThrow({ where: { id: mediaV } }))
          .silentVariants,
      ).toBeNull();
      expect(
        await prisma.mediaFile.findUnique({ where: { id: sourceId } }),
      ).toBeNull();
      await api()
        .delete(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .expect(404);
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      expect(detail.audioTracks).toHaveLength(1);
      // L'original, lui, est intact
      expect((await getText(detail.hlsUrl)).text).toBe(originalMasterBefore);
    });
  });

  describe('doublage automatique (voix de synthèse)', () => {
    const cues = [
      { start: 0.5, end: 2.5, text: 'Beloved, this morning' },
      { start: 2.5, end: 4, text: 'I want to speak to you about faith.' },
      { start: 5, end: 8, text: 'God has not forgotten your name.' },
      {
        start: 12.5,
        end: 13.5,
        text: 'So do not give up, lift up your eyes and look to the Lord who helps you.',
      },
    ];
    const auto = (voice: string, lang = 'en') =>
      api()
        .post(dubs(teachingV, `/${lang}/auto`))
        .set(bearer(pastor))
        .send({ voice });

    it('refus clairs : sous-titres absents, voix inconnue, langue d’origine, inconnu', async () => {
      const res = await auto('male').expect(400);
      expect(res.body.message).toBe(
        'Les sous-titres en anglais ne sont pas encore prêts : le doublage automatique lit leur traduction.',
      );
      await auto('robot').expect(400);
      await auto('male', 'fr').expect(400);
      await api()
        .post(dubs(teachingV, '/en/auto'))
        .set(bearer(stranger))
        .send({ voice: 'male' })
        .expect(403);
      const en = await api()
        .post(dubs(teachingV, '/en/auto'))
        .set({ ...bearer(pastor), 'Accept-Language': 'en' })
        .send({ voice: 'male' })
        .expect(400);
      expect(en.body.message).toBe(
        'The English subtitles aren’t ready yet: automatic dubbing reads their translation.',
      );
    });

    it('lit les sous-titres traduits, publié dès qu’il est prêt, lisible', async () => {
      await prisma.subtitleTrack.create({
        data: {
          mediaId: mediaV,
          language: 'en',
          source: 'TRANSLATION',
          translated: true,
          published: true,
          cues,
          cuesCount: cues.length,
        },
      });
      const overview = await api()
        .get(dubs(teachingV))
        .set(bearer(pastor))
        .expect(200);
      expect(overview.body.auto.subtitlesReady).toBe(true);

      ttsCalls.length = 0;
      const started = await auto('male').expect(200);
      expect(started.body.tracks).toEqual([
        expect.objectContaining({
          language: 'en',
          source: 'AI',
          voice: 'male',
          status: 'PROCESSING',
          published: true,
        }),
      ]);
      // En cours : pas encore pour les fidèles (le catalogue ne montre que les pistes prêtes)
      expect(
        (await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200))
          .body.audioTracks,
      ).toHaveLength(1);
      await auto('female').expect(409); // déjà en cours
      await settle();

      // Voix anglaise d'homme choisie à l'écoute, phrases entières
      expect(ttsCalls[0]).toEqual({
        lang: 'en-gb',
        voices: [['bm_george', 1]],
      });
      const ready = (
        await api().get(dubs(teachingV)).set(bearer(pastor)).expect(200)
      ).body.tracks[0];
      expect(ready).toMatchObject({
        source: 'AI',
        voice: 'male',
        status: 'READY',
        error: null,
        published: true,
        outdated: false,
      });
      expect(ready.fastShare).toBeGreaterThan(0); // la dernière phrase a dû accélérer
      expect(ready.previewUrl).toMatch(/\/en-video\/master\.m3u8$/);

      // Pas de calage pour une voix de synthèse ; retirer puis republier sans écoute exigée
      await api()
        .patch(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .send({ offsetMs: 500 })
        .expect(400);
      await api()
        .post(dubs(teachingV, '/en/unpublish'))
        .set(bearer(pastor))
        .expect(200);
      await api()
        .post(dubs(teachingV, '/en/publish'))
        .set(bearer(pastor))
        .expect(200);

      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingV}`).expect(200)
      ).body;
      expect(detail.audioTracks).toHaveLength(2);
      expect(detail.audioTracks[0]).toMatchObject({ automatic: false });
      const en = detail.audioTracks[1];
      expect(en).toMatchObject({
        language: 'en',
        dubbed: true,
        automatic: true,
      });
      const probe = await probeJson(
        en.hlsUrl,
        'stream=codec_type:format=duration',
      );
      const types = probe.streams.map((s) => s.codec_type);
      expect(types).toContain('audio');
      expect(types).toContain('video');
      expect(Math.abs(Number(probe.format.duration) - 14)).toBeLessThan(0.6);
    });

    it('sous-titres corrigés : « outdated », relance ; écoute exigée si la publication automatique est coupée', async () => {
      // DUBBING_AI_AUTO_PUBLISH=false
      const autoPublish = jest
        .spyOn(
          service as unknown as { aiAutoPublish: boolean },
          'aiAutoPublish',
          'get',
        )
        .mockReturnValue(false);
      await prisma.subtitleTrack.update({
        where: { mediaId_language: { mediaId: mediaV, language: 'en' } },
        data: { source: 'EDITED', cues: cues.slice(0, 3), cuesCount: 3 },
      });
      const before = (
        await api().get(dubs(teachingV)).set(bearer(pastor)).expect(200)
      ).body.tracks[0];
      expect(before.outdated).toBe(true);

      const restarted = await auto('female').expect(200);
      // Nouvelle version : retirée des fidèles jusqu'à la prochaine écoute
      expect(restarted.body.tracks[0]).toMatchObject({
        voice: 'female',
        status: 'PROCESSING',
        published: false,
      });
      await settle();
      const after = (
        await api().get(dubs(teachingV)).set(bearer(pastor)).expect(200)
      ).body.tracks[0];
      expect(after).toMatchObject({
        status: 'READY',
        voice: 'female',
        outdated: false,
      });
      expect(ttsCalls[ttsCalls.length - 1]).toEqual({
        lang: 'en-us',
        voices: [['af_bella', 1]],
      });
      expect(after.published).toBe(false);
      const refused = await api()
        .post(dubs(teachingV, '/en/publish'))
        .set(bearer(pastor))
        .expect(400);
      expect(refused.body.message).toBe(
        'Écoutez le doublage automatique avant de le publier.',
      );
      await api()
        .post(dubs(teachingV, '/en/publish'))
        .set(bearer(pastor))
        .send({ listened: true })
        .expect(200);
      autoPublish.mockRestore();
    });

    it('une voix enregistrée par l’église n’est jamais écrasée par la voix de synthèse', async () => {
      const track = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaV, language: 'en' },
      });
      await prisma.dubTrack.update({
        where: { id: track.id },
        data: { source: 'HUMAN' },
      });
      await auto('male').expect(409);
      await prisma.dubTrack.update({
        where: { id: track.id },
        data: { source: 'AI' },
      });
      await api()
        .delete(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .expect(200);
      await prisma.subtitleTrack.deleteMany({ where: { mediaId: mediaV } });
    });
  });

  describe('doublage d’office des nouveaux messages', () => {
    const cues = [
      { start: 0.5, end: 3, text: 'God has not forgotten your name.' },
      { start: 5, end: 8, text: 'Lift up your eyes.' },
    ];
    const enTrack = () =>
      prisma.dubTrack.findUnique({
        where: { mediaId_language: { mediaId: mediaV, language: 'en' } },
      });

    it('sous-titres traduits prêts : doublé une seule fois, voix d’homme, publié', async () => {
      // Pas encore de sous-titres anglais : rien
      expect(await service.scanAuto([mediaV])).toBe(0);
      await prisma.subtitleTrack.create({
        data: {
          mediaId: mediaV,
          language: 'en',
          source: 'TRANSLATION',
          translated: true,
          published: true,
          cues,
          cuesCount: cues.length,
        },
      });
      // Brouillon : attend la publication
      await prisma.teaching.update({
        where: { id: teachingV },
        data: { status: 'DRAFT' },
      });
      expect(await service.scanAuto([mediaV])).toBe(0);
      await prisma.teaching.update({
        where: { id: teachingV },
        data: { status: 'PUBLISHED' },
      });

      expect(await service.scanAuto([mediaV])).toBe(1);
      expect(await enTrack()).toEqual(
        expect.objectContaining({
          source: 'AI',
          voice: 'male',
          status: 'PROCESSING',
          published: true,
        }),
      );
      expect(await service.scanAuto([mediaV])).toBe(0);
      await settle();
      expect((await enTrack())?.status).toBe('READY');
      const catalog = await api()
        .get(`/api/v1/catalog/teachings/${teachingV}`)
        .expect(200);
      expect(catalog.body.audioTracks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ language: 'en', automatic: true }),
        ]),
      );

      // Supprimé par l'église : jamais recréé
      await api()
        .delete(dubs(teachingV, '/en'))
        .set(bearer(pastor))
        .expect(200);
      expect(await service.scanAuto([mediaV])).toBe(0);
      expect(await enTrack()).toBeNull();
    });

    it('une voix enregistrée existante n’est pas remplacée', async () => {
      await prisma.mediaFile.update({
        where: { id: mediaV },
        data: { autoDubAt: null },
      });
      await prisma.dubTrack.create({
        data: {
          mediaId: mediaV,
          language: 'en',
          source: 'HUMAN',
          status: 'FAILED',
        },
      });
      expect(await service.scanAuto([mediaV])).toBe(0);
      expect((await enTrack())?.source).toBe('HUMAN');
      expect(
        (await prisma.mediaFile.findUniqueOrThrow({ where: { id: mediaV } }))
          .autoDubAt,
      ).not.toBeNull();
      await prisma.dubTrack.deleteMany({ where: { mediaId: mediaV } });
      await prisma.subtitleTrack.deleteMany({ where: { mediaId: mediaV } });
      await prisma.mediaFile.update({
        where: { id: mediaV },
        data: { autoDubAt: null },
      });
    });
  });

  describe('audio seul et suppression du média', () => {
    it('doublage d’un audio : master audio de la langue, lisible', async () => {
      const voice = await uploadVoice(files.voice);
      const put = await api()
        .put(dubs(teachingA, '/en'))
        .set(bearer(pastor))
        .send({ mediaId: voice, offsetMs: -500 })
        .expect(200);
      expect(put.body.tracks[0].offsetMs).toBe(-500);
      await settle();
      const detail = (
        await api().get(`/api/v1/catalog/teachings/${teachingA}`).expect(200)
      ).body;
      expect(detail.audioTracks).toHaveLength(2);
      const en = detail.audioTracks[1];
      expect(en).toMatchObject({
        language: 'en',
        dubbed: true,
        audioHlsUrl: null,
      });
      expect(en.hlsUrl).toMatch(/\/en-audio\/master\.m3u8$/);
      expect(detail.audioTracks[0].hlsUrl).toBe(detail.hlsUrl);
      const probe = await probeJson(
        en.hlsUrl,
        'stream=codec_type:format=duration',
      );
      expect(probe.streams.map((s) => s.codec_type)).toContain('audio');
      expect(Math.abs(Number(probe.format.duration) - 14)).toBeLessThan(0.6);
    });

    it('un message en langue non prise en charge ne se double pas', async () => {
      const other = await prisma.teaching.create({
        data: {
          branchId,
          preacherId: pastorId,
          createdById: pastorId,
          title: `${tag} ln`,
          language: 'ln',
          bibleReferences: [],
          mediaId: mediaA,
          status: 'DRAFT',
        },
      });
      const voice = await uploadVoice(files.voice);
      await api()
        .put(dubs(other.id, '/en'))
        .set(bearer(pastor))
        .send({ mediaId: voice })
        .expect(400);
      await prisma.teaching.delete({ where: { id: other.id } });
    });

    it('supprimer le média : pistes, enregistrement et fichiers disparaissent', async () => {
      const track = await prisma.dubTrack.findFirstOrThrow({
        where: { mediaId: mediaA },
        include: { sourceMedia: true },
      });
      const driver = storage.driver as LocalStorageDriver;
      expect(existsSync(driver.pathFor(track.storagePrefix!))).toBe(true);
      // Le message disparaît, puis son média est retiré de la médiathèque
      await prisma.teaching.deleteMany({ where: { mediaId: mediaA } });
      await api()
        .delete(`/api/v1/media/${mediaA}`)
        .set(bearer(pastor))
        .expect(204);
      expect(await prisma.dubTrack.count({ where: { mediaId: mediaA } })).toBe(
        0,
      );
      expect(
        await prisma.mediaFile.findUnique({
          where: { id: track.sourceMediaId! },
        }),
      ).toBeNull();
      expect(existsSync(driver.pathFor(track.storagePrefix!))).toBe(false);
      expect(existsSync(driver.pathFor(track.sourceMedia!.originalPath))).toBe(
        false,
      );
    });
  });
});

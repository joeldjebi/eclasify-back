import './subtitles-env';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { SubtitleError } from '../src/subtitles/subtitle-error';
import { Cue } from '../src/subtitles/subtitle-rules';
import {
  SUBTITLE_TRANSLATOR,
  SubtitleTranslator,
} from '../src/subtitles/subtitle-translator';
import { SubtitlesService } from '../src/subtitles/subtitles.service';
import {
  TRANSCRIPTION_ENGINE,
  TranscriptionEngine,
} from '../src/subtitles/transcription-engine';
import { loginSuperAdmin, loginWithOtp, randomCiPhone } from './helpers';

/** Faux moteurs : jamais de whisper ni d'API Claude dans les tests. */
class FakeEngine implements TranscriptionEngine {
  available = true;
  calls: Array<{ language: string }> = [];
  failWith: Error | null = null;
  isAvailable() {
    return this.available;
  }
  transcribe(_path: string, language: string): Promise<Cue[]> {
    this.calls.push({ language });
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve([
      { start: 0, end: 2, text: `Bonjour (${language})` },
      { start: 2, end: 5, text: 'Que Dieu vous bénisse.' },
    ]);
  }
}
class FakeTranslator implements SubtitleTranslator {
  available = true;
  received: string[][] = [];
  isAvailable() {
    return this.available;
  }
  translate(cues: Cue[], from: string, to: string): Promise<Cue[]> {
    this.received.push(cues.map((c) => c.text));
    return Promise.resolve(
      cues.map((c) => ({ ...c, text: `[${from}>${to}] ${c.text}` })),
    );
  }
}
const engine = new FakeEngine();
const translator = new FakeTranslator();

describe('Sous-titres automatiques (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let service: SubtitlesService;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const tag = `Sub${Date.now()}`;
  let pastor: string;
  let stranger: string;
  let orgA: string;
  let orgB: string;
  let teachingA: string;
  let mediaA: string;
  let teachingB: string;
  let mediaB: string;
  let branchB: string;
  let pastorId: string;

  const makeTeaching = async (
    branchId: string,
    organizationId: string,
    n: number,
    extra: {
      forTestimony?: boolean;
      language?: string;
      kind?: 'AUDIO' | 'VIDEO';
    } = {},
  ) => {
    const media = await prisma.mediaFile.create({
      data: {
        organizationId,
        kind: extra.kind ?? 'AUDIO',
        originalPath: `test/${tag}/${n}.mp3`,
        streamPath: `test/${tag}/${n}.m4a`,
        mimeType: 'audio/mpeg',
        sizeBytes: 1000,
        durationSec: 600,
        status: 'READY',
        forTestimony: extra.forTestimony ?? false,
      },
    });
    const teaching = await prisma.teaching.create({
      data: {
        branchId,
        preacherId: pastorId,
        createdById: pastorId,
        title: `${tag} Message ${n}`,
        language: extra.language ?? 'fr',
        bibleReferences: [],
        mediaId: media.id,
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 60_000),
      },
    });
    return { teachingId: teaching.id, mediaId: media.id };
  };

  const subUrl = (id: string, suffix = '') =>
    `/api/v1/teachings/${id}/subtitles${suffix}`;

  /** Met le média en file (scan) et le traite. */
  const generate = async (mediaId: string) => {
    await service.scan();
    expect(
      await prisma.subtitleJob.findUnique({ where: { mediaId } }),
    ).not.toBeNull();
    await service.runPending();
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TRANSCRIPTION_ENGINE)
      .useValue(engine)
      .overrideProvider(SUBTITLE_TRANSLATOR)
      .useValue(translator)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    service = app.get(SubtitlesService);
    jest
      .spyOn(app.get(StorageService), 'download')
      .mockResolvedValue(undefined);

    const superAdmin = await loginSuperAdmin(app);
    pastor = await loginWithOtp(app, randomCiPhone());
    stranger = await loginWithOtp(app, randomCiPhone());
    pastorId = (await api().get('/api/v1/auth/me').set(bearer(pastor))).body
      .id as string;

    const mk = async (name: string) => {
      const org = await api()
        .post('/api/v1/organizations')
        .set(bearer(pastor))
        .send({ country: 'CI', name: `${tag} ${name}` })
        .expect(201);
      await api()
        .patch(`/api/v1/admin/organizations/${org.body.id}/verification`)
        .set(bearer(superAdmin))
        .send({ status: 'VERIFIED' })
        .expect(200);
      const branch = (
        await api()
          .get(`/api/v1/organizations/${org.body.id}`)
          .set(bearer(pastor))
      ).body.mainBranchId as string;
      return { org: org.body.id as string, branch };
    };
    const a = await mk('A');
    const b = await mk('B');
    orgA = a.org;
    orgB = b.org;
    branchB = b.branch;
    ({ teachingId: teachingA, mediaId: mediaA } = await makeTeaching(
      a.branch,
      orgA,
      1,
    ));
    ({ teachingId: teachingB, mediaId: mediaB } = await makeTeaching(
      b.branch,
      orgB,
      2,
      { language: 'en', kind: 'VIDEO' },
    ));
  });

  afterAll(async () => {
    await app.close();
  });

  it('le réglage subtitlesAutoPublish est publié par défaut et modifiable', async () => {
    const org = await api()
      .get(`/api/v1/organizations/${orgB}`)
      .set(bearer(pastor));
    expect(org.body.subtitlesAutoPublish).toBe(true);
    await api()
      .patch(`/api/v1/organizations/${orgB}`)
      .set(bearer(pastor))
      .send({ subtitlesAutoPublish: false })
      .expect(200)
      .expect((r) => expect(r.body.subtitlesAutoPublish).toBe(false));
  });

  it('avant génération : statut NONE, aucune piste, public vide', async () => {
    const res = await api()
      .get(subUrl(teachingA))
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toEqual({
      enabled: true,
      status: 'NONE',
      error: null,
      tracks: [],
    });
    const pub = await api()
      .get(`/api/v1/catalog/teachings/${teachingA}`)
      .expect(200);
    expect(pub.body.subtitles).toEqual([]);
    await api().get(subUrl(teachingA, '/fr.vtt')).expect(404);
  });

  it('génère les deux pistes (publiées d’office) et sert le VTT public', async () => {
    await generate(mediaA);
    const job = await prisma.subtitleJob.findUniqueOrThrow({
      where: { mediaId: mediaA },
    });
    expect(job).toMatchObject({
      status: 'READY',
      sourceLanguage: 'fr',
      attempts: 1,
      error: null,
    });
    expect(engine.calls.at(-1)).toEqual({ language: 'fr' });

    const res = await api()
      .get(subUrl(teachingA))
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toMatchObject({
      enabled: true,
      status: 'READY',
      error: null,
    });
    expect(res.body.tracks).toEqual([
      expect.objectContaining({
        language: 'en',
        source: 'TRANSLATION',
        published: true,
        cuesCount: 2,
      }),
      expect.objectContaining({
        language: 'fr',
        source: 'TRANSCRIPTION',
        published: true,
        cuesCount: 2,
      }),
    ]);
    expect(typeof res.body.tracks[0].updatedAt).toBe('string');

    const pub = await api()
      .get(`/api/v1/catalog/teachings/${teachingA}`)
      .expect(200);
    expect(pub.body.subtitles).toEqual([
      {
        language: 'en',
        label: 'English',
        auto: true,
        translated: true,
        url: `/api/v1/teachings/${teachingA}/subtitles/en.vtt`,
      },
      {
        language: 'fr',
        label: 'Français',
        auto: true,
        translated: false,
        url: `/api/v1/teachings/${teachingA}/subtitles/fr.vtt`,
      },
    ]);

    const vtt = await api().get(subUrl(teachingA, '/en.vtt')).expect(200);
    expect(vtt.headers['content-type']).toBe('text/vtt; charset=utf-8');
    expect(vtt.headers['cache-control']).toContain('public');
    expect(vtt.text).toContain('WEBVTT');
    expect(vtt.text).toContain(
      '00:00:00.000 --> 00:00:02.000\n[fr>en] Bonjour (fr)',
    );
    await api()
      .get(subUrl(teachingA, '/en.vtt'))
      .set('If-None-Match', vtt.headers.etag)
      .expect(304);
    await api().get(subUrl(teachingA, '/es.vtt')).expect(404);
  });

  it('organisation en relecture : pistes en brouillon, VTT 404 puis publication', async () => {
    await generate(mediaB);
    // message en anglais : transcrit en anglais, puis traduit vers le français
    // (il a pu passer avec la file du test précédent : on vérifie le résultat)
    expect(engine.calls).toContainEqual({ language: 'en' });
    expect(
      (
        await prisma.subtitleJob.findUniqueOrThrow({
          where: { mediaId: mediaB },
        })
      ).sourceLanguage,
    ).toBe('en');
    const tracks = await prisma.subtitleTrack.findMany({
      where: { mediaId: mediaB },
    });
    expect(tracks.map((t) => [t.language, t.published]).sort()).toEqual([
      ['en', false],
      ['fr', false],
    ]);
    const pub = await api()
      .get(`/api/v1/catalog/teachings/${teachingB}`)
      .expect(200);
    expect(pub.body.subtitles).toEqual([]);
    await api().get(subUrl(teachingB, '/fr.vtt')).expect(404);

    const published = await api()
      .post(subUrl(teachingB, '/fr/publish'))
      .set(bearer(pastor))
      .expect(200);
    expect(
      published.body.tracks.find(
        (t: { language: string }) => t.language === 'fr',
      ).published,
    ).toBe(true);
    await api().get(subUrl(teachingB, '/fr.vtt')).expect(200);
    await api().get(subUrl(teachingB, '/en.vtt')).expect(404);
    const pub2 = await api()
      .get(`/api/v1/catalog/teachings/${teachingB}`)
      .expect(200);
    expect(
      pub2.body.subtitles.map(
        (s: { language: string; translated: boolean }) => [
          s.language,
          s.translated,
        ],
      ),
    ).toEqual([['fr', true]]);

    await api()
      .post(subUrl(teachingB, '/fr/unpublish'))
      .set(bearer(pastor))
      .expect(200);
    await api().get(subUrl(teachingB, '/fr.vtt')).expect(404);
    await api()
      .post(subUrl(teachingB, '/es/publish'))
      .set(bearer(pastor))
      .expect(404);
  });

  it('routes de l’église : accès, lecture, édition validée', async () => {
    await api().get(subUrl(teachingA)).expect(401);
    await api().get(subUrl(teachingA)).set(bearer(stranger)).expect(403);
    await api()
      .put(subUrl(teachingA, '/fr'))
      .set(bearer(stranger))
      .send({ cues: [{ start: 0, end: 1, text: 'x' }] })
      .expect(403);
    await api()
      .post(subUrl(teachingA, '/fr/unpublish'))
      .set(bearer(stranger))
      .expect(403);
    await api()
      .post(subUrl(teachingA, '/generate'))
      .set(bearer(stranger))
      .send({})
      .expect(403);

    const track = await api()
      .get(subUrl(teachingA, '/fr'))
      .set(bearer(pastor))
      .expect(200);
    expect(track.body).toEqual({
      language: 'fr',
      source: 'TRANSCRIPTION',
      published: true,
      cues: [
        { start: 0, end: 2, text: 'Bonjour (fr)' },
        { start: 2, end: 5, text: 'Que Dieu vous bénisse.' },
      ],
    });
    await api().get(subUrl(teachingA, '/es')).set(bearer(pastor)).expect(404);

    const put = (cues: unknown) =>
      api().put(subUrl(teachingA, '/fr')).set(bearer(pastor)).send({ cues });
    await put([]).expect(400);
    await put([{ start: 2, end: 2, text: 'x' }]).expect(400);
    await put([
      { start: 0, end: 2, text: 'x' },
      { start: 1, end: 3, text: 'y' },
    ]).expect(400);
    await put([{ start: 0, end: 900, text: 'x' }]).expect(400);
    await put([{ start: 0, end: 1, text: '' }]).expect(400);
    await put([{ start: 0, end: 1, text: 'x'.repeat(201) }]).expect(400);
    await put(
      Array.from({ length: 5001 }, (_, i) => ({
        start: i,
        end: i + 0.5,
        text: 'x',
      })),
    ).expect(400);
    await put([{ start: 0, end: 1, text: 'x', extra: 1 }]).expect(400);

    const ok = await put([
      { start: 0, end: 2.5, text: 'Bonjour à tous' },
      { start: 2.5, end: 6, text: 'Dieu est bon' },
    ]).expect(200);
    expect(ok.body).toEqual({
      language: 'fr',
      source: 'EDITED',
      published: true,
      cues: [
        { start: 0, end: 2.5, text: 'Bonjour à tous' },
        { start: 2.5, end: 6, text: 'Dieu est bon' },
      ],
    });
    const pub = await api()
      .get(`/api/v1/catalog/teachings/${teachingA}`)
      .expect(200);
    expect(
      pub.body.subtitles.find((s: { language: string }) => s.language === 'fr')
        .auto,
    ).toBe(false);
    const vtt = await api().get(subUrl(teachingA, '/fr.vtt')).expect(200);
    expect(vtt.text).toContain('Dieu est bon');
  });

  it('regénération : 409 si en cours, pistes relues gardées sauf force', async () => {
    // tâche en cours → 409
    await prisma.subtitleJob.update({
      where: { mediaId: mediaA },
      data: { status: 'TRANSLATING' },
    });
    await api()
      .post(subUrl(teachingA, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(409);
    await prisma.subtitleJob.update({
      where: { mediaId: mediaA },
      data: { status: 'READY' },
    });

    // sans force : le français relu est gardé, l'anglais est retraduit depuis lui
    translator.received = [];
    const transcriptions = engine.calls.length;
    const res = await api()
      .post(subUrl(teachingA, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(200);
    expect(['QUEUED', 'TRANSCRIBING', 'TRANSLATING', 'READY']).toContain(
      res.body.status,
    );
    await service.runPending();
    expect(engine.calls.length).toBe(transcriptions);
    expect(translator.received.at(-1)).toEqual([
      'Bonjour à tous',
      'Dieu est bon',
    ]);
    const fr = await prisma.subtitleTrack.findUniqueOrThrow({
      where: { mediaId_language: { mediaId: mediaA, language: 'fr' } },
    });
    expect(fr.source).toBe('EDITED');

    // l'anglais relu n'est pas écrasé non plus
    await api()
      .put(subUrl(teachingA, '/en'))
      .set(bearer(pastor))
      .send({ cues: [{ start: 0, end: 1, text: 'Hello all' }] })
      .expect(200);
    translator.received = [];
    await api()
      .post(subUrl(teachingA, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(200);
    await service.runPending();
    expect(translator.received).toEqual([]);
    const en = await prisma.subtitleTrack.findUniqueOrThrow({
      where: { mediaId_language: { mediaId: mediaA, language: 'en' } },
    });
    expect(en.source).toBe('EDITED');

    // force : tout est refait
    await api()
      .post(subUrl(teachingA, '/generate'))
      .set(bearer(pastor))
      .send({ force: true })
      .expect(200);
    await service.runPending();
    expect(engine.calls.length).toBe(transcriptions + 1);
    const after = await prisma.subtitleTrack.findMany({
      where: { mediaId: mediaA },
    });
    expect(after.map((t) => [t.language, t.source]).sort()).toEqual([
      ['en', 'TRANSLATION'],
      ['fr', 'TRANSCRIPTION'],
    ]);
  });

  it('échecs : nouvel essai différé, puis FAILED avec un message lisible', async () => {
    const { teachingId, mediaId } = await makeTeaching(
      (await prisma.teaching.findUniqueOrThrow({ where: { id: teachingA } }))
        .branchId,
      orgA,
      3,
    );
    engine.failWith = new SubtitleError('La transcription a échoué.');
    await generate(mediaId);
    let job = await prisma.subtitleJob.findUniqueOrThrow({
      where: { mediaId },
    });
    expect(job).toMatchObject({
      status: 'QUEUED',
      attempts: 1,
      error: 'La transcription a échoué.',
    });
    expect(job.runAfter.getTime()).toBeGreaterThan(Date.now());

    // pas retraité avant l'heure
    await service.runPending();
    expect(
      (await prisma.subtitleJob.findUniqueOrThrow({ where: { mediaId } }))
        .attempts,
    ).toBe(1);

    for (let n = 2; n <= 3; n++) {
      await prisma.subtitleJob.update({
        where: { mediaId },
        data: { runAfter: new Date() },
      });
      await service.runPending();
    }
    job = await prisma.subtitleJob.findUniqueOrThrow({ where: { mediaId } });
    expect(job).toMatchObject({ status: 'FAILED', attempts: 3 });

    const res = await api()
      .get(subUrl(teachingId))
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'FAILED',
      error: 'La transcription a échoué.',
    });
    const en = await api()
      .get(subUrl(teachingId) + '?lang=en')
      .set(bearer(pastor))
      .expect(200);
    expect(en.body.error).toBe('Transcription failed.');

    // erreur définitive : un seul essai
    engine.failWith = new SubtitleError(
      'Aucune parole n’a été reconnue.',
      false,
    );
    const res2 = await api()
      .post(subUrl(teachingId, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(200);
    expect(res2.body.status).not.toBe('NONE');
    await service.runPending();
    job = await prisma.subtitleJob.findUniqueOrThrow({ where: { mediaId } });
    expect(job).toMatchObject({ status: 'FAILED', attempts: 1 });

    // reprise une fois le moteur rétabli
    engine.failWith = null;
    await api()
      .post(subUrl(teachingId, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(200);
    await service.runPending();
    expect(
      (await prisma.subtitleJob.findUniqueOrThrow({ where: { mediaId } }))
        .status,
    ).toBe('READY');
  });

  it('reprise après redémarrage : les tâches en cours repartent de la file', async () => {
    await prisma.subtitleJob.update({
      where: { mediaId: mediaB },
      data: { status: 'TRANSCRIBING' },
    });
    expect(await service.resumeInterrupted()).toBeGreaterThanOrEqual(1);
    expect(
      (
        await prisma.subtitleJob.findUniqueOrThrow({
          where: { mediaId: mediaB },
        })
      ).status,
    ).toBe('QUEUED');
    await service.runPending();
    expect(
      (
        await prisma.subtitleJob.findUniqueOrThrow({
          where: { mediaId: mediaB },
        })
      ).status,
    ).toBe('READY');
  });

  it('sans clé de traduction : seule la langue parlée est sous-titrée', async () => {
    const { mediaId } = await makeTeaching(branchB, orgB, 4);
    translator.available = false;
    await generate(mediaId);
    translator.available = true;
    const tracks = await prisma.subtitleTrack.findMany({ where: { mediaId } });
    expect(tracks.map((t) => t.language)).toEqual(['fr']);
    expect(
      (await prisma.subtitleJob.findUniqueOrThrow({ where: { mediaId } }))
        .status,
    ).toBe('READY');
  });

  it('témoignages et langues non gérées : jamais mis en file', async () => {
    const t = await makeTeaching(branchB, orgB, 5, { forTestimony: true });
    const es = await makeTeaching(branchB, orgB, 6, { language: 'es' });
    await service.scan();
    expect(
      await prisma.subtitleJob.count({
        where: { mediaId: { in: [t.mediaId, es.mediaId] } },
      }),
    ).toBe(0);
    await api().get(subUrl(t.teachingId)).set(bearer(pastor)).expect(404);
    await api()
      .post(subUrl(es.teachingId, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(400);
  });

  it('fonction indisponible (whisper absent) : statut clair, rien n’est mis en file', async () => {
    engine.available = false;
    const { teachingId, mediaId } = await makeTeaching(branchB, orgB, 7);
    expect(await service.scan()).toBe(0);
    const res = await api()
      .get(subUrl(teachingId))
      .set(bearer(pastor))
      .expect(200);
    expect(res.body).toEqual({
      enabled: false,
      status: 'NONE',
      error: null,
      tracks: [],
    });
    await api()
      .post(subUrl(teachingId, '/generate'))
      .set(bearer(pastor))
      .send({})
      .expect(503);
    expect(await prisma.subtitleJob.count({ where: { mediaId } })).toBe(0);
    engine.available = true;
  });

  it('suppression du média : pistes et tâche supprimées', async () => {
    expect(
      await prisma.subtitleTrack.count({ where: { mediaId: mediaA } }),
    ).toBeGreaterThan(0);
    await prisma.teaching.delete({ where: { id: teachingA } });
    await prisma.mediaFile.delete({ where: { id: mediaA } });
    expect(
      await prisma.subtitleTrack.count({ where: { mediaId: mediaA } }),
    ).toBe(0);
    expect(await prisma.subtitleJob.count({ where: { mediaId: mediaA } })).toBe(
      0,
    );
  });
});

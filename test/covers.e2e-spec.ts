import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { LocalStorageDriver } from '../src/storage/local-storage.driver';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { backfillCoverThumbnails } from '../src/media/thumbnail-backfill';
import { PrismaService } from '../src/prisma/prisma.service';
import { StorageService } from '../src/storage/storage.service';
import { createTestApp, loginSuperAdmin, markVerifiedByToken } from './helpers';

/**
 * Pochettes : miniature automatique des vidéos, versions recadrées des couvertures,
 * ordre de secours (enseignement → série → vidéo → logo → aucune) et rattrapage.
 */
describe('Pochettes des enseignements (e2e)', () => {
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  let prisma: PrismaService;
  let storage: StorageService;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  const dir = mkdtempSync(join(tmpdir(), 'eclesify-covers-'));
  const videoFile = join(dir, 'predication.mp4');
  const audioFile = join(dir, 'predication.wav');
  const coverFile = join(dir, 'couverture.jpg');
  const logoFile = join(dir, 'logo.png');

  let pastor: string;
  let orgId: string;
  let slug: string;
  let branchId: string;

  /** Chemin local d'un fichier du stockage (les tests utilisent le stockage local). */
  const localPath = (key: string) =>
    (storage.driver as LocalStorageDriver).pathFor(key);

  const dimensions = (path: string) =>
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      path,
    ])
      .toString()
      .trim();

  const upload = async (kind: string, path: string, contentType: string) => {
    const res = await api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', kind)
      .attach('file', path, { contentType })
      .expect(201);
    await processor.whenIdle();
    return res.body.id as string;
  };

  const publish = async (body: Record<string, unknown>) => {
    const t = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send(body)
      .expect(201);
    await api()
      .post(`/api/v1/teachings/${t.body.id}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);
    return t.body.id as string;
  };

  const catalogTeaching = async (id: string) =>
    (await api().get(`/api/v1/catalog/teachings/${id}`).expect(200)).body as {
      coverUrl: string | null;
      coverWideUrl: string | null;
      coverSource: string | null;
    };

  /** Le lien signé renvoie bien une image. */
  const expectImage = async (url: string | null) => {
    expect(url).toBeTruthy();
    const { pathname, search } = new URL(url!);
    const res = await api()
      .get(pathname + search)
      .expect(200);
    expect(res.headers['content-type']).toMatch(/image\//);
  };

  beforeAll(async () => {
    const ff = (...args: string[]) =>
      execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
    ff(
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=1280x720:rate=25:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      videoFile,
    );
    ff('-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', audioFile);
    // Couverture portrait (600×900) avec un bloc EXIF ajouté à la main
    const plain = join(dir, 'plain.jpg');
    ff('-f', 'lavfi', '-i', 'testsrc=size=600x900', '-frames:v', '1', plain);
    const jpeg = readFileSync(plain);
    const tiff = Buffer.from([
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00,
    ]);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(payload.length + 2);
    writeFileSync(
      coverFile,
      Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from([0xff, 0xe1]),
        length,
        payload,
        jpeg.subarray(2),
      ]),
    );
    ff(
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=200x200',
      '-frames:v',
      '1',
      logoFile,
    );

    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `covers-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Anne',
        lastName: 'Pochette',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église Pochettes ${Date.now()}` })
      .expect(201);
    orgId = org.body.id;
    slug = org.body.slug;
    branchId = org.body.mainBranchId;
    await api()
      .patch(`/api/v1/admin/organizations/${orgId}/verification`)
      .set(bearer(await loginSuperAdmin(app)))
      .send({ status: 'VERIFIED' })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let videoId: string;
  let coverId: string;

  it('extrait une miniature 16:9 et carrée de chaque vidéo traitée', async () => {
    videoId = await upload('VIDEO', videoFile, 'video/mp4');
    const media = await prisma.mediaFile.findUniqueOrThrow({
      where: { id: videoId },
    });
    expect(media.status).toBe('READY');
    expect(media.thumbnailPath).toMatch(/thumbnail-wide\.jpg$/);
    expect(media.thumbnailSquarePath).toMatch(/thumbnail-square\.jpg$/);
    expect(dimensions(localPath(media.thumbnailPath!))).toBe('1280,720');
    expect(dimensions(localPath(media.thumbnailSquarePath!))).toBe('1000,1000');
  }, 60_000);

  it('crée les versions carrée et 16:9 d’une image choisie comme couverture, sans EXIF', async () => {
    coverId = await upload('IMAGE', coverFile, 'image/jpeg');
    const before = await prisma.mediaFile.findUniqueOrThrow({
      where: { id: coverId },
    });
    expect(before.thumbnailPath).toBeNull(); // pas tant qu'elle ne sert pas de couverture
    expect(readFileSync(localPath(before.originalPath)).includes('Exif')).toBe(
      true,
    );

    const draft = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({ title: 'Brouillon illustré', coverId })
      .expect(201);
    expect(draft.body.coverSource).toBe('teaching');
    expect(draft.body.cover).toEqual({ id: coverId, status: 'READY' });
    await expectImage(draft.body.coverUrl);
    await expectImage(draft.body.coverWideUrl);

    const media = await prisma.mediaFile.findUniqueOrThrow({
      where: { id: coverId },
    });
    const square = localPath(media.thumbnailSquarePath!);
    const wide = localPath(media.thumbnailPath!);
    expect(dimensions(square)).toBe('1000,1000');
    expect(dimensions(wide)).toBe('1280,720');
    for (const file of [square, wide]) {
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(bytes.includes('Exif')).toBe(false);
    }
    // L'original est conservé
    expect(readFileSync(localPath(media.originalPath)).length).toBeGreaterThan(
      0,
    );
    // L'aperçu du back-office donne un lien vers l'image envoyée
    const preview = await api()
      .get(`/api/v1/media/${coverId}`)
      .set(bearer(pastor))
      .expect(200);
    await expectImage(preview.body.previewUrl);
  });

  it('suit l’ordre de secours : enseignement → série → vidéo → logo → aucune', async () => {
    // Audio sans couverture, ministère sans logo : aucune image
    const audioId = await upload('AUDIO', audioFile, 'audio/wav');
    const audioTeaching = await publish({
      title: 'Audio nu',
      mediaId: audioId,
    });
    expect(await catalogTeaching(audioTeaching)).toMatchObject({
      coverUrl: null,
      coverWideUrl: null,
      coverSource: null,
    });

    // Avec un logo : le logo, sans version 16:9
    const logoId = await upload('IMAGE', logoFile, 'image/png');
    await api()
      .patch(`/api/v1/organizations/${orgId}`)
      .set(bearer(pastor))
      .send({ logoMediaId: logoId })
      .expect(200);
    const withLogo = await catalogTeaching(audioTeaching);
    expect(withLogo.coverSource).toBe('logo');
    expect(withLogo.coverWideUrl).toBeNull();
    await expectImage(withLogo.coverUrl);

    // Une vidéo : sa miniature passe avant le logo
    const videoTeaching = await publish({
      title: 'Vidéo sans couverture',
      mediaId: videoId,
    });
    const fromVideo = await catalogTeaching(videoTeaching);
    expect(fromVideo.coverSource).toBe('video');
    await expectImage(fromVideo.coverUrl);
    await expectImage(fromVideo.coverWideUrl);

    // Liste du catalogue : même résultat, sans lien de lecture
    const list = await api()
      .get(`/api/v1/catalog/teachings?organizationId=${orgId}`)
      .expect(200);
    const listed = (
      list.body.items as { id: string; coverSource: string }[]
    ).find((t) => t.id === videoTeaching);
    expect(listed?.coverSource).toBe('video');

    // Série sans couverture : l'image de son premier épisode vidéo
    const series = await api()
      .post(`/api/v1/branches/${branchId}/series`)
      .set(bearer(pastor))
      .send({ title: 'Série sans image' })
      .expect(201);
    await api()
      .patch(`/api/v1/teachings/${videoTeaching}`)
      .set(bearer(pastor))
      .send({ seriesId: series.body.id, episodeNumber: 1 })
      .expect(200);
    let seriesDetail = await api()
      .get(`/api/v1/catalog/series/${series.body.id}`)
      .expect(200);
    expect(seriesDetail.body.coverSource).toBe('video');
    expect(seriesDetail.body.teachings[0].coverSource).toBe('video');

    // Couverture de la série : elle passe avant la vidéo (série et épisodes)
    const seriesCover = await upload('IMAGE', coverFile, 'image/jpeg');
    const updatedSeries = await api()
      .patch(`/api/v1/series/${series.body.id}`)
      .set(bearer(pastor))
      .send({ coverId: seriesCover })
      .expect(200);
    expect(updatedSeries.body.coverSource).toBe('series');
    expect((await catalogTeaching(videoTeaching)).coverSource).toBe('series');
    seriesDetail = await api()
      .get(`/api/v1/catalog/series/${series.body.id}`)
      .expect(200);
    expect(seriesDetail.body.coverSource).toBe('series');
    expect(seriesDetail.body.teachings[0].coverSource).toBe('series');
    const org = await api()
      .get(`/api/v1/catalog/organizations/${slug}`)
      .expect(200);
    expect(
      (org.body.series as { id: string; coverSource: string }[]).find(
        (s) => s.id === series.body.id,
      )?.coverSource,
    ).toBe('series');

    // Couverture propre à l'enseignement : elle passe avant tout
    await api()
      .patch(`/api/v1/teachings/${videoTeaching}`)
      .set(bearer(pastor))
      .send({ coverId })
      .expect(200);
    const own = await catalogTeaching(videoTeaching);
    expect(own.coverSource).toBe('teaching');
    await expectImage(own.coverWideUrl);

    // Retirer la couverture : retour à celle de la série
    const removed = await api()
      .patch(`/api/v1/teachings/${videoTeaching}`)
      .set(bearer(pastor))
      .send({ coverId: null })
      .expect(200);
    expect(removed.body.coverId).toBeNull();
    expect(removed.body.coverSource).toBe('series');

    // Le back-office voit la même pochette que l'app, sans chemins de stockage
    const backoffice = await api()
      .get(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .expect(200);
    const row = (backoffice.body.items as Record<string, unknown>[]).find(
      (t) => t.id === audioTeaching,
    );
    expect(row?.coverSource).toBe('logo');
    expect(JSON.stringify(backoffice.body)).not.toMatch(
      /thumbnail|originalPath/,
    );
  });

  it('rattrape les miniatures des vidéos et couvertures déjà traitées', async () => {
    // Fichiers traités avant la fonctionnalité : sans miniature
    await prisma.mediaFile.updateMany({
      where: { id: { in: [videoId, coverId] } },
      data: { thumbnailPath: null, thumbnailSquarePath: null },
    });
    const only = { mediaIds: [videoId, coverId] };
    const report = await backfillCoverThumbnails(
      prisma,
      storage,
      undefined,
      only,
    );
    expect(report).toEqual({ videos: 1, images: 1, failed: 0 });

    const [video, cover] = await Promise.all(
      [videoId, coverId].map((id) =>
        prisma.mediaFile.findUniqueOrThrow({ where: { id } }),
      ),
    );
    expect(dimensions(localPath(video.thumbnailPath!))).toBe('1280,720');
    expect(dimensions(localPath(video.thumbnailSquarePath!))).toBe('1000,1000');
    expect(dimensions(localPath(cover.thumbnailPath!))).toBe('1280,720');

    // Idempotent : un second passage ne retraite pas ces fichiers
    expect(
      await backfillCoverThumbnails(prisma, storage, undefined, only),
    ).toEqual({ videos: 0, images: 0, failed: 0 });
    const again = await prisma.mediaFile.findUniqueOrThrow({
      where: { id: videoId },
    });
    expect(again.updatedAt).toEqual(video.updatedAt);
  }, 60_000);
});

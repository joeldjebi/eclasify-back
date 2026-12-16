import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { MediaProcessorService } from '../src/media/media-processor.service';
import { createTestApp, loginSuperAdmin, markVerifiedByToken } from './helpers';

/** Prédication vidéo : envoi, compression MP4 + piste audio, publication, liens dans le catalogue. */
describe('Prédications vidéo (e2e)', () => {
  let app: INestApplication<App>;
  let processor: MediaProcessorService;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-video-'));
  const withSound = join(dir, 'predication.mp4');
  const silent = join(dir, 'muette.mp4');
  let pastor: string;
  let branchId: string;
  let orgId: string;

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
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
      withSound,
    ]);
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=25:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      silent,
    ]);

    app = await createTestApp();
    processor = app.get(MediaProcessorService);
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `video-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Paul',
        lastName: 'Video',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    pastor = reg.body.accessToken;
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: 'Église Vidéo Test' })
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
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = (path: string) =>
    api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', 'VIDEO')
      .attach('file', path, { contentType: 'video/mp4' });

  it('compresse une vidéo en MP4 480p et extrait sa piste audio', async () => {
    const res = await upload(withSound).expect(201);
    expect(res.body.status).toBe('PROCESSING');
    await processor.whenIdle();

    const media = await api()
      .get(`/api/v1/media/${res.body.id}`)
      .set(bearer(pastor))
      .expect(200);
    expect(media.body.status).toBe('READY');
    expect(media.body.durationSec).toBe(3);
    expect(media.body.videoPath).toMatch(/video\.mp4$/);

    const teaching = await api()
      .post(`/api/v1/branches/${branchId}/teachings`)
      .set(bearer(pastor))
      .send({ title: 'Prédication filmée', mediaId: res.body.id })
      .expect(201);
    await api()
      .post(`/api/v1/teachings/${teaching.body.id}/publish`)
      .set(bearer(pastor))
      .send({})
      .expect(200);

    const list = await api()
      .get(`/api/v1/catalog/teachings?organizationId=${orgId}`)
      .expect(200);
    expect(list.body.items[0].mediaKind).toBe('VIDEO');
    expect(list.body.items[0].videoUrl).toBeUndefined();

    const detail = await api()
      .get(`/api/v1/catalog/teachings/${teaching.body.id}`)
      .expect(200);
    expect(detail.body.mediaKind).toBe('VIDEO');
    for (const key of ['videoUrl', 'streamUrl']) {
      const url = new URL(detail.body[key]);
      const file = await api()
        .get(url.pathname + url.search)
        .buffer(true)
        .expect(200);
      expect(file.headers['content-type']).toMatch(
        key === 'videoUrl' ? /video\/mp4/ : /audio\/mp4/,
      );
    }
    // La vidéo est réduite à 480 lignes au plus
    const url = new URL(detail.body.videoUrl);
    const out = join(dir, 'telechargee.mp4');
    const file = await api()
      .get(url.pathname + url.search)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    writeFileSync(out, file.body as Buffer);
    const height = execFileSync('ffprobe', [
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
    expect(Number(height)).toBe(480);
  });

  it('accepte une vidéo sans son (pas de piste audio seule)', async () => {
    const res = await upload(silent).expect(201);
    await processor.whenIdle();
    const media = await api()
      .get(`/api/v1/media/${res.body.id}`)
      .set(bearer(pastor))
      .expect(200);
    expect(media.body.status).toBe('READY');
    expect(media.body.videoPath).toBeTruthy();
  });

  it('refuse un format vidéo non pris en charge', () =>
    api()
      .post(`/api/v1/branches/${branchId}/media`)
      .set(bearer(pastor))
      .field('kind', 'VIDEO')
      .attach('file', withSound, { contentType: 'video/avi' })
      .expect(400));
});

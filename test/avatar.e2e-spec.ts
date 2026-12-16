import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as request from 'supertest';
import { App } from 'supertest/types';
import {
  createTestApp,
  loginWithOtp,
  markVerifiedByToken,
  randomCiPhone,
} from './helpers';

/** Photo de profil : envoi, recadrage carré, remplacement, suppression. */
describe('Photo de profil (e2e)', () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-avatar-test-'));
  const landscape = join(dir, 'paysage.png');
  const portrait = join(dir, 'portrait.jpg');
  const fake = join(dir, 'faux.png');

  /** Chemin local d'un lien signé du stockage de test (http://hôte/api/v1/files/...). */
  const pathOf = (url: string) => new URL(url).pathname + new URL(url).search;

  const ffmpeg = (source: string, out: string) =>
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      source,
      '-frames:v',
      '1',
      out,
    ]);

  beforeAll(async () => {
    ffmpeg('testsrc=size=1200x800', landscape);
    ffmpeg('testsrc=size=300x600', portrait);
    writeFileSync(fake, 'ceci n’est pas une image');
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('un fidèle ajoute, change puis retire sa photo', async () => {
    const token = await loginWithOtp(app, randomCiPhone());

    const before = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(before.body.avatarUrl).toBeNull();
    expect(before.body.avatar).toBeUndefined();

    const first = await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', landscape, { contentType: 'image/png' })
      .expect(200);
    expect(first.body.avatarUrl).toContain('/api/v1/files/');
    expect(first.body.avatar).toBeUndefined();

    // L'image servie est un JPEG carré de 512 px
    const file = await api()
      .get(pathOf(first.body.avatarUrl))
      .buffer(true)
      .expect(200);
    const saved = join(dir, 'servie.jpg');
    writeFileSync(saved, file.body as Buffer);
    const size = execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,codec_name',
      '-of',
      'csv=p=0',
      saved,
    ])
      .toString()
      .trim();
    expect(size).toBe('mjpeg,512,512');

    // Le lien est recalculé à chaque lecture
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(me.body.avatarUrl).toContain('/api/v1/files/');

    // Changement : l'ancienne image est supprimée
    const second = await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', portrait, { contentType: 'image/jpeg' })
      .expect(200);
    expect(second.body.avatarUrl).not.toBe(first.body.avatarUrl);
    await api().get(pathOf(first.body.avatarUrl)).expect(404);
    await api().get(pathOf(second.body.avatarUrl)).expect(200);

    // Suppression : retour aux initiales
    const removed = await api()
      .delete('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .expect(200);
    expect(removed.body.avatarUrl).toBeNull();
    await api().get(pathOf(second.body.avatarUrl)).expect(404);

    // Retirer une photo absente ne pose pas de problème
    await api().delete('/api/v1/auth/me/avatar').set(bearer(token)).expect(200);
  });

  it('refuse un fichier absent, d’un autre format ou falsifié', async () => {
    const token = await loginWithOtp(app, randomCiPhone());
    await api().post('/api/v1/auth/me/avatar').set(bearer(token)).expect(400);
    await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', landscape, { contentType: 'image/gif' })
      .expect(400);
    await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', fake, { contentType: 'image/png' })
      .expect(400);
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(me.body.avatarUrl).toBeNull();
  });

  it('refuse une photo de plus de 5 Mo', async () => {
    const token = await loginWithOtp(app, randomCiPhone());
    const big = join(dir, 'lourde.png');
    writeFileSync(
      big,
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        Buffer.alloc(5 * 1024 * 1024 + 10),
      ]),
    );
    // Le serveur peut couper la connexion avant la fin de l'envoi (EPIPE) :
    // dans ce cas on vérifie seulement que rien n'a été enregistré
    const status = await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', big, { contentType: 'image/png' })
      .then(
        (res) => res.status,
        (error: NodeJS.ErrnoException) => error.code,
      );
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(status);
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(me.body.avatarUrl).toBeNull();
  });

  it('exige une connexion', async () => {
    await api().post('/api/v1/auth/me/avatar').expect(401);
    await api().delete('/api/v1/auth/me/avatar').expect(401);
  });

  it('la photo apparaît dans l’équipe d’une branche', async () => {
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({
        email: `avatar-${Date.now()}@test.local`,
        password: 'motdepasse-solide',
        firstName: 'Marc',
        lastName: 'Photo',
      })
      .expect(201);
    await markVerifiedByToken(app, reg.body.accessToken as string);
    const pastor = reg.body.accessToken as string;
    await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(pastor))
      .attach('file', landscape, { contentType: 'image/png' })
      .expect(200);
    const org = await api()
      .post('/api/v1/organizations')
      .set(bearer(pastor))
      .send({ country: 'CI', name: `Église Photo ${Date.now()}` })
      .expect(201);

    const members = await api()
      .get(`/api/v1/branches/${org.body.mainBranchId}/members`)
      .set(bearer(pastor))
      .expect(200);
    expect(members.body).toHaveLength(1);
    expect(members.body[0].user.avatarUrl).toContain('/api/v1/files/');
    expect(members.body[0].user.avatar).toBeUndefined();
  });
});

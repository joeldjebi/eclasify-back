import { imageCacheTestDir } from './image-cache-env';
import { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import * as sharpModule from 'sharp';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { LocalStorageDriver } from '../src/storage/local-storage.driver';
import { StorageService } from '../src/storage/storage.service';
import { createTestApp, loginWithOtp, randomCiPhone } from './helpers';

/** Cache des images sur le disque du serveur (/api/v1/img/…), devant le stockage. */
describe("Cache d'images (e2e)", () => {
  let app: INestApplication<App>;
  const api = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const dir = imageCacheTestDir;
  const cacheDir = join(dir, 'cache');
  const photo = join(dir, 'photo.png');
  const pathOf = (url: string) => new URL(url).pathname + new URL(url).search;
  const cachedFiles = () =>
    existsSync(cacheDir)
      ? readdirSync(cacheDir).flatMap((d) => readdirSync(join(cacheDir, d)))
      : [];

  beforeAll(async () => {
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=600x600',
      '-frames:v',
      '1',
      photo,
    ]);
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.IMAGE_CACHE;
    delete process.env.IMAGE_CACHE_PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  it('sert les images par le cache, les garde sur le disque, refuse les liens altérés', async () => {
    const token = await loginWithOtp(app, randomCiPhone());
    const res = await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', photo, { contentType: 'image/png' })
      .expect(200);
    const url = res.body.avatarUrl as string;
    expect(url).toContain('/api/v1/img/');

    // Lien stable d'un appel à l'autre (cache du navigateur et de l'app)
    const me = await api()
      .get('/api/v1/auth/me')
      .set(bearer(token))
      .expect(200);
    expect(me.body.avatarUrl).toBe(url);

    expect(cachedFiles()).toHaveLength(0);
    const first = await api().get(pathOf(url)).buffer(true).expect(200);
    expect(first.headers['content-type']).toBe('image/jpeg');
    expect(first.headers['cache-control']).toBe('private, max-age=86400');
    expect((first.body as Buffer).length).toBeGreaterThan(1000);
    expect(cachedFiles()).toHaveLength(1);

    // Deuxième demande : servie depuis le disque, même si le stockage ne l'a plus
    const storage = app.get(StorageService);
    const key = Buffer.from(
      new URL(url).pathname.split('/')[4],
      'base64url',
    ).toString();
    const original = (storage.driver as LocalStorageDriver).pathFor(key);
    rmSync(original);
    const second = await api().get(pathOf(url)).buffer(true).expect(200);
    expect(second.body).toEqual(first.body);

    // Lien altéré ou expiré : refusé
    const u = new URL(url);
    u.searchParams.set('s', 'faux');
    await api()
      .get(u.pathname + u.search)
      .expect(403);
    const old = new URL(url);
    old.searchParams.set('e', '1000');
    await api()
      .get(old.pathname + old.search)
      .expect(403);
  });

  it('sert du WebP aux navigateurs et à l’app, réduit à la largeur demandée', async () => {
    const token = await loginWithOtp(app, randomCiPhone());
    const res = await api()
      .post('/api/v1/auth/me/avatar')
      .set(bearer(token))
      .attach('file', photo, { contentType: 'image/png' })
      .expect(200);
    const path = pathOf(res.body.avatarUrl as string);
    const sharp = ((sharpModule as unknown as { default?: typeof sharpModule })
      .default ?? sharpModule) as unknown as (b: Buffer) => sharpModule.Sharp;
    const meta = async (body: Buffer) => sharp(body).metadata();

    const jpeg = await api()
      .get(path)
      .set('Accept', '*/*')
      .buffer(true)
      .expect(200);
    expect(jpeg.headers['content-type']).toBe('image/jpeg');
    expect(jpeg.headers.vary).toContain('Accept');

    const browser = await api()
      .get(path)
      .set('Accept', 'image/avif,image/webp,image/apng,*/*')
      .buffer(true)
      .expect(200);
    expect(browser.headers['content-type']).toBe('image/webp');
    expect((await meta(browser.body as Buffer)).format).toBe('webp');
    expect((browser.body as Buffer).length).toBeLessThan(
      (jpeg.body as Buffer).length,
    );

    // L'app Flutter (« Dart/… ») lit le WebP sans l'annoncer
    const appRes = await api()
      .get(`${path}&w=320`)
      .set('User-Agent', 'Dart/3.9 (dart:io)')
      .buffer(true)
      .expect(200);
    expect(appRes.headers['content-type']).toBe('image/webp');
    const small = await meta(appRes.body as Buffer);
    expect([small.format, small.width]).toEqual(['webp', 320]);

    // Largeur hors liste : taille d'origine (512 px) ; jamais agrandie
    const odd = await api()
      .get(`${path}&w=333`)
      .set('Accept', '*/*')
      .buffer(true)
      .expect(200);
    expect((await meta(odd.body as Buffer)).width).toBe(512);
    const big = await api()
      .get(`${path}&w=1080`)
      .set('Accept', 'image/webp')
      .buffer(true)
      .expect(200);
    expect((await meta(big.body as Buffer)).width).toBe(512);

    // Réduite en JPEG pour un client sans WebP
    const smallJpeg = await api()
      .get(`${path}&w=160`)
      .set('Accept', '*/*')
      .buffer(true)
      .expect(200);
    expect(smallJpeg.headers['content-type']).toBe('image/jpeg');
    expect((await meta(smallJpeg.body as Buffer)).width).toBe(160);
  });

  it('sert le début des flux HLS par le cache des médias (/seg), ouvert à hls.js', async () => {
    const storage = app.get(StorageService);
    const media = storage.mediaCache!;
    const key = 'organizations/o/media/m/hls/video/360p/seg_00001.m4s';
    const original = (storage.driver as LocalStorageDriver).pathFor(key);
    mkdirSync(dirname(original), { recursive: true });
    writeFileSync(original, Buffer.alloc(4096, 7));
    const url = media.url(key, 3600, 3600);
    expect(url).toContain('/api/v1/seg/');
    const res = await api()
      .get(pathOf(url))
      .set('Origin', 'https://eclesify.com')
      .buffer(true)
      .expect(200);
    expect(res.headers['content-type']).toBe('video/iso.segment');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect((res.body as Buffer).length).toBe(4096);
    // Lien du cache d'images refusé par /seg (secrets distincts) ; lien altéré refusé
    const forged = new URL(url);
    forged.searchParams.set('s', 'faux');
    await api()
      .get(forged.pathname + forged.search)
      .expect(403);
    const asImage = pathOf(url).replace('/api/v1/seg/', '/api/v1/img/');
    await api().get(asImage).expect(403);
  });

  it("renvoie vers le stockage quand l'image n'est pas encore en cache et que la récupération échoue", async () => {
    const storage = app.get(StorageService);
    const url = await storage.signedUrl(
      'organizations/absente/media/x/thumbnail.jpg',
    );
    expect(url).toContain('/api/v1/img/');
    const res = await api().get(pathOf(url)).expect(302);
    expect(res.headers.location).toContain('/api/v1/files/');
  });

  it('ne met jamais en cache les pièces d’identité, documents, ni le HLS', async () => {
    const storage = app.get(StorageService);
    for (const key of [
      'servants/p/kyc/m.jpg',
      'organizations/o/documents/m/original.png',
      'organizations/o/media/m/hls/poster.jpg',
      'organizations/o/media/m/original.mp4',
    ]) {
      expect(await storage.signedUrl(key)).toContain('/api/v1/files/');
    }
  });

  it("n'applique pas la limite de requêtes aux images (écrans chargés, IP partagées)", async () => {
    const storage = app.get(StorageService);
    const url = await storage.signedUrl(
      'organizations/absente/media/y/cover.jpg',
    );
    for (let i = 0; i < 120; i++) {
      const res = await api()
        .get(pathOf(url))
        .set('X-Forwarded-For', '203.0.113.9');
      expect(res.status).not.toBe(429);
    }
  });
});

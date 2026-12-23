import { ConfigService } from '@nestjs/config';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Env } from '../../config/env.validation';
import { HlsStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ImageCache } from '../../storage/image-cache';
import { StorageDriver } from '../../storage/storage-driver';
import { StorageService } from '../../storage/storage.service';
import { HlsPlaylistService } from './hls-playlist.service';

/** Début des flux HLS par le cache des médias du serveur (lecture qui démarre sans attendre le stockage). */
describe('HlsPlaylistService : début de lecture par le cache du serveur', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eclesify-hls-cache-'));
  const prefix = 'organizations/o/media/m/hls/';
  const variant = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:6.0,',
    'seg_00001.m4s',
    '#EXTINF:6.0,',
    'seg_00002.m4s',
    '#EXTINF:6.0,',
    'seg_00003.m4s',
    '#EXTINF:6.0,',
    'seg_00004.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n');

  let downloads: string[];
  const driver: StorageDriver = {
    put: jest.fn(),
    delete: jest.fn(),
    deletePrefix: jest.fn(),
    readText: jest.fn(() => Promise.reject(new Error('lecture directe'))),
    signedUrl: (key) => Promise.resolve(`https://wasabi.example/${key}?sig`),
    download: async (key, dest) => {
      downloads.push(key);
      const { writeFile } = await import('node:fs/promises');
      await writeFile(dest, key.endsWith('.m3u8') ? variant : 'octets');
    },
  };

  const config = {
    get: (k: string) =>
      ({
        HLS_PLAYLIST_TOKEN_TTL_MINUTES: 360,
        HLS_SEGMENT_URL_TTL_HOURS: 12,
        PUBLIC_API_URL: 'https://api.example',
      })[k],
    getOrThrow: () => 'secret-de-test-assez-long-pour-hmac',
  } as unknown as ConfigService<Env, true>;

  const prisma = {
    mediaFile: {
      findUnique: () =>
        Promise.resolve({
          hlsStatus: HlsStatus.READY,
          hlsPrefix: prefix,
          hlsVariants: [{ id: '360p', set: 'video' }],
          silentVariants: null,
        }),
    },
  } as unknown as PrismaService;

  const service = (withCache: boolean) => {
    const storage = {
      driver,
      mediaCache: withCache
        ? new ImageCache(driver, {
            kind: 'media',
            path: join(dir, `c${Math.random()}`),
            maxBytes: 1e8,
            publicApiUrl: 'https://api.example',
            secret: 'x',
          })
        : null,
      readText: (k: string) => driver.readText(k),
      signedUrl: (k: string) => driver.signedUrl(k, 1, 1),
    } as unknown as StorageService;
    return new HlsPlaylistService(prisma, storage, config);
  };

  beforeEach(() => {
    downloads = [];
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("sert l'initialisation et les 2 premiers segments par le cache, la suite par le stockage", async () => {
    const hls = service(true);
    const body = await hls.playlist(hls.issueToken('m'), 'video', '360p.m3u8');
    const text = body.text.toString();
    expect(text).toMatch(
      /#EXT-X-MAP:URI="https:\/\/api\.example\/api\/v1\/seg\/[^"]+\/init\.mp4\?e=\d+&s=/,
    );
    const uris = text.split('\n').filter((l) => l && !l.startsWith('#'));
    expect(uris[0]).toMatch(/\/api\/v1\/seg\/.+\/seg_00001\.m4s\?e=/);
    expect(uris[1]).toMatch(/\/api\/v1\/seg\/.+\/seg_00002\.m4s\?e=/);
    expect(uris[2]).toBe(
      `https://wasabi.example/${prefix}video/seg_00003.m4s?sig`,
    );
    expect(uris[3]).toBe(
      `https://wasabi.example/${prefix}video/seg_00004.m4s?sig`,
    );
    // La playlist elle-même a été lue par le cache du serveur (gardée sur disque)
    expect(downloads).toEqual([`${prefix}video/360p.m3u8`]);
  });

  it('sans cache : tout par le stockage, comme avant', async () => {
    const hls = service(false);
    (driver.readText as jest.Mock).mockResolvedValueOnce(variant);
    const text = (
      await hls.playlist(hls.issueToken('m'), 'video', '360p.m3u8')
    ).text.toString();
    expect(text).not.toContain('/api/v1/seg/');
    expect(text).toContain(
      `URI="https://wasabi.example/${prefix}video/init.mp4?sig"`,
    );
  });

  it('un lien du cache des médias ne vaut rien pour le cache des images (et inversement)', () => {
    const media = new ImageCache(driver, {
      kind: 'media',
      path: dir,
      maxBytes: 1,
      publicApiUrl: 'x',
      secret: 's',
    });
    const images = new ImageCache(driver, {
      kind: 'image',
      path: dir,
      maxBytes: 1,
      publicApiUrl: 'x',
      secret: 's',
    });
    const url = new URL(
      media.url(`${prefix}video/seg_00001.m4s`, 3600),
      'http://h',
    );
    const [token] = url.pathname.split('/').slice(-2);
    expect(
      media.verify(
        token,
        Number(url.searchParams.get('e')),
        url.searchParams.get('s')!,
      ),
    ).toBe(`${prefix}video/seg_00001.m4s`);
    expect(
      images.verify(
        token,
        Number(url.searchParams.get('e')),
        url.searchParams.get('s')!,
      ),
    ).toBeNull();
    expect(media.handles('servants/p/kyc/x.mp4')).toBe(false);
    expect(images.handles(`${prefix}poster.jpg`)).toBe(false);
  });
});

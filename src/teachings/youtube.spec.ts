import { BadRequestException } from '@nestjs/common';
import { resolveCover } from './cover';
import {
  acceptableExternalDuration,
  isYoutubeHost,
  requireYoutubeVideoId,
  youtubeThumbnailUrl,
  youtubeVideoIdOf,
} from './youtube';
import { StorageService } from '../storage/storage.service';

describe('Enseignement YouTube', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
    ['youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('reconnaît %s', (link, id) => {
    expect(youtubeVideoIdOf(link)).toBe(id);
  });

  it.each([
    'https://www.youtube.com/@EgliseSourceDeVie',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.facebook.com/eglise/videos/123456',
    'https://vimeo.com/123456',
    'https://www.youtube.com/watch?v=court',
  ])('refuse %s', (link) => {
    expect(youtubeVideoIdOf(link)).toBeNull();
  });

  it('distingue un lien de chaîne YouTube d’un autre site', () => {
    expect(isYoutubeHost('https://www.youtube.com/@Eglise')).toBe(true);
    expect(isYoutubeHost('youtu.be/x')).toBe(true);
    expect(isYoutubeHost('https://notyoutube.com/x')).toBe(false);
    expect(isYoutubeHost('pas un lien')).toBe(false);
  });

  it('requireYoutubeVideoId : vide = retrait, lien invalide = 400', () => {
    expect(requireYoutubeVideoId(null)).toBeNull();
    expect(requireYoutubeVideoId('  ')).toBeNull();
    expect(requireYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'dQw4w9WgXcQ',
    );
    expect(() => requireYoutubeVideoId('https://vimeo.com/1')).toThrow(
      BadRequestException,
    );
  });

  it('durée remontée par le lecteur : bornée et arrondie', () => {
    expect(acceptableExternalDuration(1834.6)).toBe(1835);
    expect(acceptableExternalDuration(3)).toBeNull();
    expect(acceptableExternalDuration(13 * 3600)).toBeNull();
    expect(acceptableExternalDuration(Number.NaN)).toBeNull();
    expect(acceptableExternalDuration('1800')).toBeNull();
    expect(acceptableExternalDuration(undefined)).toBeNull();
  });

  it('pochette : miniature YouTube après la couverture et avant le logo', async () => {
    const storage = {
      signedUrl: (p: string) => Promise.resolve(`signed:${p}`),
    } as unknown as StorageService;
    const thumb = youtubeThumbnailUrl('dQw4w9WgXcQ');
    expect(thumb).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    await expect(
      resolveCover(storage, {
        youtubeVideoId: 'dQw4w9WgXcQ',
        logoUrl: 'logo.png',
      }),
    ).resolves.toEqual({
      coverUrl: thumb,
      coverWideUrl: thumb,
      coverSource: 'video',
    });
    const withCover = await resolveCover(storage, {
      teaching: {
        originalPath: 'o.jpg',
        thumbnailPath: 'w.jpg',
        thumbnailSquarePath: 's.jpg',
      },
      youtubeVideoId: 'dQw4w9WgXcQ',
    });
    expect(withCover.coverSource).toBe('teaching');
  });
});

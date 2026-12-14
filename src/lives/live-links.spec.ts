import { embedUrlFor, parseLiveLink } from './live-links';

describe('parseLiveLink', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['youtube.com/watch?v=dQw4w9WgXcQ&t=10s', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ?feature=share', 'dQw4w9WgXcQ'],
  ])('reconnaît YouTube : %s', (url, id) => {
    const parsed = parseLiveLink(url);
    expect(parsed?.platform).toBe('YOUTUBE');
    expect(parsed?.videoId).toBe(id);
    expect(embedUrlFor(parsed!)).toBe(`https://www.youtube.com/embed/${id}`);
  });

  it.each([
    'https://www.facebook.com/EgliseGrace/videos/1234567890/',
    'https://web.facebook.com/EgliseGrace/videos/culte-du-dimanche/1234567890',
    'https://www.facebook.com/watch/?v=1234567890',
    'https://www.facebook.com/watch/live/?v=1234567890',
    'https://fb.watch/abCdEf12/',
  ])('reconnaît Facebook : %s', (url) => {
    const parsed = parseLiveLink(url);
    expect(parsed?.platform).toBe('FACEBOOK');
    expect(embedUrlFor(parsed!)).toBe(
      `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(parsed!.url)}`,
    );
  });

  it('reconnaît TikTok (sans lecteur intégré)', () => {
    const parsed = parseLiveLink(
      'https://www.tiktok.com/@eglise.grace/live?lang=fr',
    );
    expect(parsed).toEqual({
      platform: 'TIKTOK',
      url: 'https://www.tiktok.com/@eglise.grace/live',
      videoId: null,
    });
    expect(embedUrlFor(parsed!)).toBeNull();
  });

  it('force https', () => {
    expect(parseLiveLink('http://youtu.be/dQw4w9WgXcQ')?.url).toBe(
      'https://youtu.be/dQw4w9WgXcQ',
    );
  });

  it.each([
    '',
    'bonjour',
    'https://www.youtube.com/@MonEglise',
    'https://www.youtube.com/watch?v=court',
    'https://www.facebook.com/EgliseGrace',
    'https://www.tiktok.com/@eglise.grace',
    'https://www.tiktok.com/@eglise.grace/video/123',
    'https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'javascript:alert(1)',
  ])('refuse un lien non reconnu : %s', (url) => {
    expect(parseLiveLink(url)).toBeNull();
  });
});

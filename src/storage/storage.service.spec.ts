import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { defaultStableWindow, StorageService } from './storage.service';

describe('StorageService.signedUrl', () => {
  const storage = () =>
    new StorageService({
      get: (k: string) =>
        ({
          MEDIA_URL_TTL_MINUTES: 360,
          STORAGE_DRIVER: 'local',
          STORAGE_LOCAL_PATH: '/tmp/eclesify-test-storage',
          PUBLIC_API_URL: 'http://localhost:3000',
        })[k],
      getOrThrow: () => 'secret',
    } as unknown as ConfigService<Env, true>);

  afterEach(() => jest.useRealTimers());

  it('garde le même lien pendant la fenêtre (cache des images)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-23T10:05:00Z'));
    const s = storage();
    const a = await s.signedUrl('org/media/cover.jpg');
    jest.setSystemTime(new Date('2026-12-23T10:55:00Z'));
    expect(await s.signedUrl('org/media/cover.jpg')).toBe(a);
    jest.setSystemTime(new Date('2026-12-23T11:01:00Z'));
    expect(await s.signedUrl('org/media/cover.jpg')).not.toBe(a);
  });

  it('fenêtre = ttl / 6, au plus 1 h, aucune sous 1 min', () => {
    expect(defaultStableWindow(21600)).toBe(3600);
    expect(defaultStableWindow(600)).toBe(100);
    expect(defaultStableWindow(300)).toBeUndefined();
  });
});

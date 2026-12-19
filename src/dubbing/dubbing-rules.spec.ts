import { buildMasterPlaylist } from '../media/hls/hls-plan';
import {
  buildConformArgs,
  buildDubDownloadArgs,
  buildDubVideoMaster,
  buildSilentRemuxArgs,
  checkDubDuration,
  dubAudioFilter,
  dubAudioMeasured,
  dubOriginalLanguage,
  durationTolerance,
  playlistDuration,
  SilentVariant,
} from './dubbing-rules';

describe('tolérance de durée', () => {
  it('prend le plus grand de ±3 % et ±5 s', () => {
    expect(durationTolerance(60)).toBe(5); // 3 % = 1,8 s
    expect(durationTolerance(100)).toBe(5); // 3 % = 3 s
    expect(durationTolerance(3600)).toBeCloseTo(108); // 3 % = 108 s
  });

  it('accepte l’écart limite et refuse au-delà, avec un message clair', () => {
    expect(checkDubDuration(3600 + 108, 3600)).toEqual({ ok: true });
    expect(checkDubDuration(3600 - 108, 3600)).toEqual({ ok: true });
    expect(checkDubDuration(100 + 5, 100)).toEqual({ ok: true });
    const bad = checkDubDuration(3600 + 120, 3600);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.message).toMatch(/62 min 00 s.*60 min 00 s.*108 s/);
    }
    expect(checkDubDuration(40, 100).ok).toBe(false);
  });
});

describe('langue du message', () => {
  it('ne reconnaît que fr et en', () => {
    expect(dubOriginalLanguage('fr')).toBe('fr');
    expect(dubOriginalLanguage('en-US')).toBe('en');
    expect(dubOriginalLanguage('ln')).toBeNull();
    expect(dubOriginalLanguage(null)).toBeNull();
  });
});

describe('calage de la voix (filtre audio)', () => {
  it('retarde la voix pour un décalage positif', () => {
    const f = dubAudioFilter(2500, 120);
    expect(f.startsWith('adelay=2500:all=1,loudnorm')).toBe(true);
    expect(f).toContain('apad=whole_dur=120.000');
    expect(f.endsWith('atrim=end=120.000')).toBe(true);
  });

  it('coupe le début pour un décalage négatif', () => {
    const f = dubAudioFilter(-3000, 90.5);
    expect(
      f.startsWith('atrim=start=3.000,asetpts=PTS-STARTPTS,loudnorm'),
    ).toBe(true);
    expect(f).toContain('atrim=end=90.500');
  });

  it('sans décalage : normalisation puis durée exacte, mono 44,1 kHz', () => {
    const f = dubAudioFilter(0, 60);
    expect(f).not.toMatch(/adelay|atrim=start/);
    expect(f.startsWith('loudnorm=I=-16')).toBe(true);
    expect(f).toContain('aresample=44100,aformat=channel_layouts=mono');
    // le silence est ajouté après la normalisation (loudnorm ne doit pas « voir » le silence)
    expect(f.indexOf('loudnorm')).toBeLessThan(f.indexOf('apad'));
  });
});

describe('arguments ffmpeg', () => {
  it('conforme la voix en WAV mono', () => {
    const args = buildConformArgs('in.m4a', 'out.wav', 1000, 61.2, 2);
    expect(args).toEqual(
      expect.arrayContaining(['-i', 'in.m4a', '-vn', '-c:a', 'pcm_s16le']),
    );
    expect(args[args.indexOf('-af') + 1]).toBe(dubAudioFilter(1000, 61.2));
    expect(args[args.length - 1]).toBe('out.wav');
  });

  it('remux vidéo : copie du flux image, sans son, segments fMP4 de 6 s', () => {
    const args = buildSilentRemuxArgs('v/240p.m3u8', '/tmp/o');
    expect(args).toEqual(
      expect.arrayContaining(['-map', '0:v:0', '-c:v', 'copy', '-an']),
    );
    expect(args).not.toContain('libx264');
    expect(args[args.indexOf('-hls_time') + 1]).toBe('6');
    expect(args[args.indexOf('-hls_segment_type') + 1]).toBe('fmp4');
    expect(args[args.length - 1]).toBe('/tmp/o/index.m3u8');
  });

  it('fichier hors-ligne : image + voix copiées, ou voix seule', () => {
    const video = buildDubDownloadArgs('v.m3u8', 'a.m3u8', 'o.mp4');
    expect(video).toEqual(
      expect.arrayContaining(['-map', '0:v:0', '-map', '1:a:0', '-c', 'copy']),
    );
    const audio = buildDubDownloadArgs(null, 'a.m3u8', 'o.m4a');
    expect(audio).not.toContain('1:a:0');
    expect(audio).toEqual(expect.arrayContaining(['-map', '0:a:0']));
  });
});

const silent: SilentVariant[] = [
  {
    id: '360p',
    height: 360,
    width: 640,
    frameRate: 25,
    bitrate: 185_000,
    peakBitrate: 194_000,
    sizeBytes: 1,
  },
  {
    id: '240p',
    height: 240,
    width: 426,
    frameRate: 25,
    bitrate: 95_000,
    peakBitrate: 97_000,
    sizeBytes: 1,
  },
];
const standard = { bitrate: 63_000, peakBitrate: 66_000, codecs: 'mp4a.40.2' };

describe('master HLS par langue', () => {
  const master = buildDubVideoMaster('en', silent, standard);
  const lines = master.split('\n');

  it('ne contient QUE la langue demandée, par défaut et sélectionnée automatiquement', () => {
    const media = lines.filter((l) => l.startsWith('#EXT-X-MEDIA'));
    expect(media).toHaveLength(1);
    expect(media[0]).toContain('TYPE=AUDIO');
    expect(media[0]).toContain('LANGUAGE="en"');
    expect(media[0]).toContain('NAME="English"');
    expect(media[0]).toContain('DEFAULT=YES');
    expect(media[0]).toContain('AUTOSELECT=YES');
    expect(media[0]).toContain('URI="audio.m3u8"');
    expect(master).not.toContain('LANGUAGE="fr"');
  });

  it('associe chaque variante vidéo sans son au groupe audio, du plus léger au plus lourd', () => {
    const inf = lines.filter((l) => l.startsWith('#EXT-X-STREAM-INF'));
    expect(inf).toHaveLength(2);
    expect(inf.every((l) => l.includes('AUDIO="dub"'))).toBe(true);
    expect(
      lines.filter((l) => l.endsWith('.m3u8') && !l.startsWith('#')),
    ).toEqual(['silent-240p.m3u8', 'silent-360p.m3u8']);
    // débit annoncé = image + voix
    expect(inf[0]).toContain('BANDWIDTH=163000');
    expect(inf[0]).toContain('AVERAGE-BANDWIDTH=158000');
    expect(inf[0]).toContain('CODECS="avc1.4d401f,mp4a.40.2"');
    expect(inf[0]).toContain('RESOLUTION=426x240');
  });

  it('master à une variante : un seul rung (image sans son) + le groupe audio de la langue', () => {
    const one = buildDubVideoMaster('en', [silent[1]], standard).split('\n');
    expect(one.filter((l) => l.startsWith('#EXT-X-STREAM-INF'))).toHaveLength(
      1,
    );
    expect(one.filter((l) => l.startsWith('#EXT-X-MEDIA'))).toHaveLength(1);
    expect(one).toContain('silent-240p.m3u8');
    expect(one).not.toContain('silent-360p.m3u8');
  });

  it('français : libellé et langue fr', () => {
    expect(buildDubVideoMaster('fr', silent, standard)).toContain(
      'NAME="Français",LANGUAGE="fr",DEFAULT=YES',
    );
  });

  it('master audio seul : mêmes variantes légère et standard que l’original', () => {
    const text = buildMasterPlaylist(
      dubAudioMeasured([
        {
          id: 'standard',
          bitrate: 63_000,
          peakBitrate: 66_000,
          sizeBytes: 1,
          codecs: 'mp4a.40.2',
          audioCodec: 'aac-lc',
        },
        {
          id: 'light',
          bitrate: 48_000,
          peakBitrate: 50_000,
          sizeBytes: 1,
          codecs: 'mp4a.40.2',
          audioCodec: 'aac-lc',
        },
      ]),
    );
    expect(text.split('\n').filter((l) => l.endsWith('.m3u8'))).toEqual([
      'light.m3u8',
      'standard.m3u8',
    ]);
  });
});

describe('durée d’une playlist', () => {
  it('additionne les EXTINF', () => {
    expect(
      playlistDuration(
        '#EXTINF:6.000000,\na\n#EXTINF:6.000000,\nb\n#EXTINF:4.5,\nc',
      ),
    ).toBeCloseTo(16.5);
  });
});

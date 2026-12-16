import {
  buildEncodeArgs,
  buildMasterPlaylist,
  chooseLightAudio,
  gopFrames,
  LIGHT_AUDIO_HE,
  LIGHT_AUDIO_LC,
  measureBitrates,
  parseMediaPlaylist,
  planVideoRungs,
  prefixPlaylistUris,
  targetFps,
} from './hls-plan';

describe('HLS : plan de conversion', () => {
  it("ajoute le 720p seulement si la source l'atteint, sans jamais agrandir", () => {
    const ids = (h: number) => planVideoRungs(h).map((r) => r.id);
    expect(ids(1080)).toEqual(['240p', '360p', '480p', '720p']);
    expect(ids(720)).toEqual(['240p', '360p', '480p', '720p']);
    expect(ids(719)).toEqual(['240p', '360p', '480p']);
    expect(ids(360)).toEqual(['240p', '360p']);
    // Plus petit que 240p : une seule variante, à la hauteur de la source (paire)
    expect(planVideoRungs(145).map((r) => r.height)).toEqual([144]);
  });

  it('règle la cadence et les GOP sur des segments de 6 s', () => {
    expect(targetFps('30000/1001')).toEqual({
      expr: '30000/1001',
      value: 30000 / 1001,
    });
    expect(targetFps('25/1').value).toBe(25);
    expect(targetFps('60/1').value).toBe(30);
    expect(targetFps('50/1').value).toBe(25);
    expect(targetFps('0/0').value).toBe(25);
    expect(gopFrames(25)).toBe(150);
    expect(gopFrames(30000 / 1001)).toBe(180);
  });

  it('choisit HE-AAC seulement avec libfdk_aac, sinon AAC-LC 48 kbps', () => {
    expect(chooseLightAudio('auto', true)).toBe(LIGHT_AUDIO_HE);
    expect(chooseLightAudio('auto', false)).toBe(LIGHT_AUDIO_LC);
    expect(chooseLightAudio('aac-lc', true)).toBe(LIGHT_AUDIO_LC);
    expect(() => chooseLightAudio('he-aac', false)).toThrow(/libfdk_aac/);
    expect(LIGHT_AUDIO_HE.bitrate).toBe(32_000);
    expect(LIGHT_AUDIO_LC.bitrate).toBe(48_000);
  });

  const plan = (over = {}) => ({
    rungs: planVideoRungs(720),
    hasVideo: true,
    hasAudio: true,
    fps: targetFps('25/1'),
    light: LIGHT_AUDIO_LC,
    threads: 2,
    ...over,
  });

  it('un seul passage ffmpeg : split, plafonds de débit et images clés alignées', () => {
    const a = buildEncodeArgs(plan(), 'in.mp4', '/out');
    const get = (flag: string) => a[a.indexOf(flag) + 1];
    expect(a.filter((x) => x === '-i')).toHaveLength(1);
    expect(get('-filter_complex')).toContain('split=4');
    expect(get('-filter_complex')).toContain('asplit=6');
    expect(get('-g')).toBe('150');
    expect(get('-keyint_min')).toBe('150');
    expect(get('-sc_threshold')).toBe('0');
    expect(get('-hls_time')).toBe('6');
    expect(get('-hls_segment_type')).toBe('fmp4');
    expect(get('-maxrate:v:0')).toBe('220k');
    expect(get('-bufsize:v:3')).toBe('3000k');
    expect(get('-var_stream_map')).toBe(
      'v:0,a:0,name:240p v:1,a:1,name:360p v:2,a:2,name:480p v:3,a:3,name:720p a:4,name:light a:5,name:standard',
    );
    // audio de chaque variante vidéo : AAC 64 kbps mono
    expect(get('-b:a:0')).toBe('64000');
    expect(get('-b:a:4')).toBe('48000');
    expect(get('-ac')).toBe('1');
  });

  it('HE-AAC : libfdk_aac avec le profil aac_he à 32 kbps', () => {
    const a = buildEncodeArgs(
      plan({ light: LIGHT_AUDIO_HE }),
      'in.mp4',
      '/out',
    );
    expect(a[a.indexOf('-c:a:4') + 1]).toBe('libfdk_aac');
    expect(a[a.indexOf('-profile:a:4') + 1]).toBe('aac_he');
    expect(a[a.indexOf('-b:a:4') + 1]).toBe('32000');
  });

  it('audio seul et vidéo muette', () => {
    const audio = buildEncodeArgs(
      plan({ rungs: [], hasVideo: false }),
      'in.m4a',
      '/out',
    );
    expect(audio).not.toContain('libx264');
    expect(audio[audio.indexOf('-var_stream_map') + 1]).toBe(
      'a:0,name:light a:1,name:standard',
    );
    const silent = buildEncodeArgs(
      plan({ hasAudio: false, rungs: planVideoRungs(360) }),
      'in.mp4',
      '/out',
    );
    expect(silent[silent.indexOf('-var_stream_map') + 1]).toBe(
      'v:0,name:240p v:1,name:360p',
    );
    expect(silent.join(' ')).not.toContain('asplit');
  });

  it('master playlist : BANDWIDTH et RESOLUTION, du plus léger au plus lourd', () => {
    const master = buildMasterPlaylist([
      {
        id: '480p',
        bandwidth: 900_000,
        averageBandwidth: 600_000,
        sizeBytes: 1,
        codecs: 'avc1.4d401f,mp4a.40.2',
        width: 854,
        height: 480,
        frameRate: 30000 / 1001,
      },
      {
        id: '240p',
        bandwidth: 300_000,
        averageBandwidth: 200_000,
        sizeBytes: 1,
        codecs: 'avc1.4d401f,mp4a.40.2',
        width: 426,
        height: 240,
        frameRate: 30000 / 1001,
      },
    ]);
    expect(master).toBe(
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-INDEPENDENT-SEGMENTS',
        '#EXT-X-STREAM-INF:BANDWIDTH=300000,AVERAGE-BANDWIDTH=200000,RESOLUTION=426x240,FRAME-RATE=29.970,CODECS="avc1.4d401f,mp4a.40.2"',
        '240p.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=900000,AVERAGE-BANDWIDTH=600000,RESOLUTION=854x480,FRAME-RATE=29.970,CODECS="avc1.4d401f,mp4a.40.2"',
        '480p.m3u8',
        '',
      ].join('\n'),
    );
  });

  it('lit une playlist ffmpeg, mesure les débits et préfixe les URI', () => {
    const text =
      '#EXTM3U\n#EXT-X-MAP:URI="init_1.mp4"\n#EXTINF:6.006000,\nseg_00000.m4s\n#EXTINF:0.5,\nseg_00001.m4s\n#EXT-X-ENDLIST\n';
    const parsed = parseMediaPlaylist(text);
    expect(parsed.initName).toBe('init_1.mp4');
    expect(parsed.segments).toEqual([
      { name: 'seg_00000.m4s', seconds: 6.006 },
      { name: 'seg_00001.m4s', seconds: 0.5 },
    ]);
    // Le dernier segment, très court (0,5 s), n'entre pas dans le calcul du pic
    const m = measureBitrates([
      { bytes: 6006, seconds: 6.006 },
      { bytes: 5000, seconds: 0.5 },
    ]);
    expect(m.bytes).toBe(11006);
    expect(m.peak).toBe(m.average); // moyenne (13 534) > débit du segment complet (8 000)
    const steady = measureBitrates([
      { bytes: 6000, seconds: 6 },
      { bytes: 12000, seconds: 6 },
      { bytes: 50, seconds: 0.2 },
    ]);
    expect(steady.peak).toBe(16000);
    const prefixed = prefixPlaylistUris(text, '360p');
    expect(prefixed).toContain('#EXT-X-MAP:URI="360p/init_1.mp4"');
    expect(prefixed).toContain('\n360p/seg_00000.m4s\n');
  });
});

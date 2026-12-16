/**
 * Préparation HLS : choix des variantes, arguments ffmpeg et master playlists.
 * Fonctions pures (testées sans ffmpeg) ; l'exécution est dans hls-encoder.ts.
 */

export const SEGMENT_SECONDS = 6;
export const AUDIO_SAMPLE_RATE = 44100;
export const STANDARD_AUDIO_BITRATE = 64_000;

/** Échelle vidéo pensée pour la data mobile chère et les réseaux faibles (Afrique de l'Ouest). */
export interface VideoRung {
  id: string;
  height: number;
  /** CRF x264 : qualité visée, le plafond ci-dessous borne les pics de débit */
  crf: number;
  maxrateK: number;
  bufsizeK: number;
}

export const VIDEO_LADDER: VideoRung[] = [
  { id: '240p', height: 240, crf: 30, maxrateK: 220, bufsizeK: 440 },
  { id: '360p', height: 360, crf: 29, maxrateK: 450, bufsizeK: 900 },
  { id: '480p', height: 480, crf: 28, maxrateK: 800, bufsizeK: 1600 },
  { id: '720p', height: 720, crf: 27, maxrateK: 1500, bufsizeK: 3000 },
];

/** Hauteur maximale de la variante utilisée pour le fichier hors-ligne (MP4 360p). */
export const DOWNLOAD_VIDEO_HEIGHT = 360;

export interface LightAudio {
  codec: 'he-aac' | 'aac-lc';
  bitrate: number;
  /** Étiquette CODECS du master playlist */
  codecs: string;
}

export const LIGHT_AUDIO_HE: LightAudio = {
  codec: 'he-aac',
  bitrate: 32_000,
  codecs: 'mp4a.40.5',
};
/** Repli quand ffmpeg n'a pas libfdk_aac : l'encodeur AAC natif ne sait faire que de l'AAC-LC. */
export const LIGHT_AUDIO_LC: LightAudio = {
  codec: 'aac-lc',
  bitrate: 48_000,
  codecs: 'mp4a.40.2',
};

export function chooseLightAudio(
  setting: 'auto' | 'he-aac' | 'aac-lc',
  fdkAvailable: boolean,
): LightAudio {
  if (setting === 'he-aac') {
    if (!fdkAvailable) {
      throw new Error(
        "HLS_LIGHT_AUDIO_CODEC=he-aac demande libfdk_aac, absent de l'ffmpeg de ce serveur.",
      );
    }
    return LIGHT_AUDIO_HE;
  }
  if (setting === 'auto' && fdkAvailable) return LIGHT_AUDIO_HE;
  return LIGHT_AUDIO_LC;
}

/**
 * Variantes vidéo : 240p, 360p, 480p, et 720p seulement si la source l'atteint. On ne fait
 * jamais grossir une source ; une source plus petite que 240p n'a qu'une variante, à sa hauteur.
 */
export function planVideoRungs(sourceHeight: number): VideoRung[] {
  const rungs = VIDEO_LADDER.filter((r) => r.height <= sourceHeight);
  if (rungs.length > 0) return rungs;
  return [
    {
      ...VIDEO_LADDER[0],
      height: Math.max(2, sourceHeight - (sourceHeight % 2)),
    },
  ];
}

/** Cadence retenue : celle de la source, plafonnée à 30 i/s (≈ ½ débit pour du 60 i/s inutile). */
export function targetFps(rate: string | undefined): {
  expr: string;
  value: number;
} {
  const [n, d] = (rate ?? '').split('/').map(Number);
  let value = d ? n / d : n;
  if (!Number.isFinite(value) || value < 5 || value > 120) value = 25;
  // 50 / 60 i/s → 25 / 30 i/s (le double ne sert à rien pour une prédication)
  if (value > 45) value /= 2;
  else if (value > 30.01) value = 30;
  // Cadences NTSC (29.97, 23.976) conservées exactement
  const ntsc = [
    { v: 30000 / 1001, e: '30000/1001' },
    { v: 24000 / 1001, e: '24000/1001' },
  ].find((x) => Math.abs(x.v - value) < 0.02);
  if (ntsc) return { expr: ntsc.e, value: ntsc.v };
  const rounded = Math.round(value);
  return { expr: String(rounded), value: rounded };
}

/** Images par GOP : un GOP = un segment de 6 s, pour des images clés alignées sur les segments. */
export const gopFrames = (fps: number) => Math.round(fps * SEGMENT_SECONDS);

export interface EncodePlan {
  /** Variantes vidéo (avec audio 64 kbps intégré), vide pour un audio */
  rungs: VideoRung[];
  hasVideo: boolean;
  /** La source a une piste audio (une vidéo muette n'a que des variantes vidéo) */
  hasAudio: boolean;
  fps: { expr: string; value: number };
  light: LightAudio;
  threads: number;
}

/** Noms des variantes audio seul. */
export const AUDIO_LIGHT_ID = 'light';
export const AUDIO_STANDARD_ID = 'standard';

/**
 * Arguments ffmpeg d'un seul passage : la source est décodée une fois, la vidéo est découpée par
 * `split` vers chaque échelle, l'audio par `asplit` (audio de chaque variante vidéo + audio léger
 * + audio standard). Sorties HLS fMP4 de 6 s, une par variante, dans `outDir/<id>/`.
 */
export function buildEncodeArgs(
  plan: EncodePlan,
  input: string,
  outDir: string,
): string[] {
  const { rungs, hasVideo, fps, light } = plan;
  const gop = String(gopFrames(fps.value));
  const nRungs = hasVideo ? rungs.length : 0;
  const nAudio = plan.hasAudio ? nRungs + 2 : 0;

  const graph: string[] = [];
  if (hasVideo) {
    const split = rungs.map((_, i) => `[s${i}]`).join('');
    graph.push(
      nRungs > 1
        ? `[0:v:0]fps=${fps.expr},split=${nRungs}${split}`
        : `[0:v:0]fps=${fps.expr}[s0]`,
    );
    rungs.forEach((r, i) =>
      graph.push(`[s${i}]scale=-2:${r.height}:flags=bicubic[v${i}]`),
    );
  }
  if (plan.hasAudio) {
    const aOut = Array.from({ length: nAudio }, (_, i) => `[a${i}]`).join('');
    graph.push(
      `[0:a:0]aresample=${AUDIO_SAMPLE_RATE},aformat=channel_layouts=mono,asplit=${nAudio}${aOut}`,
    );
  }

  const args = [
    '-y',
    '-v',
    'error',
    '-nostats',
    '-threads',
    String(plan.threads),
    '-i',
    input,
    '-filter_complex',
    graph.join(';'),
  ];
  const map: string[] = [];
  const streamMap: string[] = [];
  rungs.slice(0, nRungs).forEach((r, i) => {
    map.push('-map', `[v${i}]`);
    if (plan.hasAudio) map.push('-map', `[a${i}]`);
    streamMap.push(
      plan.hasAudio ? `v:${i},a:${i},name:${r.id}` : `v:${i},name:${r.id}`,
    );
  });
  if (plan.hasAudio) {
    map.push('-map', `[a${nRungs}]`, '-map', `[a${nRungs + 1}]`);
    streamMap.push(`a:${nRungs},name:${AUDIO_LIGHT_ID}`);
    streamMap.push(`a:${nRungs + 1},name:${AUDIO_STANDARD_ID}`);
  }
  args.push(...map);

  if (hasVideo) {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-profile:v',
      'main',
      '-level',
      '3.1',
      '-pix_fmt',
      'yuv420p',
      // Images clés toutes les 6 s exactement (= un segment), sans coupe de scène supplémentaire
      '-g',
      gop,
      '-keyint_min',
      gop,
      '-sc_threshold',
      '0',
    );
    rungs.forEach((r, i) =>
      args.push(
        `-crf:v:${i}`,
        String(r.crf),
        `-maxrate:v:${i}`,
        `${r.maxrateK}k`,
        `-bufsize:v:${i}`,
        `${r.bufsizeK}k`,
      ),
    );
  }
  if (plan.hasAudio) {
    for (let i = 0; i < nRungs; i++) {
      args.push(
        `-c:a:${i}`,
        'aac',
        `-b:a:${i}`,
        String(STANDARD_AUDIO_BITRATE),
      );
    }
    const li = nRungs;
    if (light.codec === 'he-aac') {
      args.push(`-c:a:${li}`, 'libfdk_aac', `-profile:a:${li}`, 'aac_he');
    } else {
      args.push(`-c:a:${li}`, 'aac');
    }
    args.push(
      `-b:a:${li}`,
      String(light.bitrate),
      `-c:a:${li + 1}`,
      'aac',
      `-b:a:${li + 1}`,
      String(STANDARD_AUDIO_BITRATE),
      '-ac',
      '1',
      '-ar',
      String(AUDIO_SAMPLE_RATE),
    );
  }
  args.push(
    '-f',
    'hls',
    '-hls_time',
    String(SEGMENT_SECONDS),
    '-hls_playlist_type',
    'vod',
    '-hls_list_size',
    '0',
    '-hls_segment_type',
    'fmp4',
    '-hls_flags',
    'independent_segments',
    '-hls_fmp4_init_filename',
    'init.mp4',
    '-hls_segment_filename',
    `${outDir}/%v/seg_%05d.m4s`,
    '-var_stream_map',
    streamMap.join(' '),
    `${outDir}/%v/index.m3u8`,
  );
  return args;
}

export interface MeasuredVariant {
  id: string;
  /** Débit moyen réel, bits/s */
  averageBandwidth: number;
  /** Plus haut débit d'un segment, bits/s (BANDWIDTH du master) */
  bandwidth: number;
  sizeBytes: number;
  codecs: string;
  width?: number;
  height?: number;
  frameRate?: number;
}

/** Master playlist : variantes du plus léger au plus lourd (le lecteur démarre sur la première). */
export function buildMasterPlaylist(variants: MeasuredVariant[]): string {
  const sorted = [...variants].sort((a, b) => a.bandwidth - b.bandwidth);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const v of sorted) {
    const attrs = [
      `BANDWIDTH=${v.bandwidth}`,
      `AVERAGE-BANDWIDTH=${v.averageBandwidth}`,
      ...(v.width && v.height ? [`RESOLUTION=${v.width}x${v.height}`] : []),
      ...(v.frameRate ? [`FRAME-RATE=${v.frameRate.toFixed(3)}`] : []),
      `CODECS="${v.codecs}"`,
    ];
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(',')}`, `${v.id}.m3u8`);
  }
  return `${lines.join('\n')}\n`;
}

export interface PlaylistStats {
  segments: { name: string; seconds: number }[];
  initName: string | null;
}

/** Lit une playlist produite par ffmpeg : segments, durées, fichier d'initialisation fMP4. */
export function parseMediaPlaylist(text: string): PlaylistStats {
  const segments: PlaylistStats['segments'] = [];
  let initName: string | null = null;
  let pending: number | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const map = /^#EXT-X-MAP:.*URI="([^"]+)"/.exec(line);
    if (map) initName = map[1];
    const inf = /^#EXTINF:([\d.]+)/.exec(line);
    if (inf) pending = Number(inf[1]);
    else if (line && !line.startsWith('#') && pending !== null) {
      segments.push({ name: line, seconds: pending });
      pending = null;
    }
  }
  return { segments, initName };
}

/** Débits réels d'une variante à partir de la taille de ses segments. */
export function measureBitrates(
  segments: { bytes: number; seconds: number }[],
): { average: number; peak: number; bytes: number } {
  const totalBytes = segments.reduce((s, x) => s + x.bytes, 0);
  const totalSeconds = segments.reduce((s, x) => s + x.seconds, 0);
  const average = totalSeconds > 0 ? (totalBytes * 8) / totalSeconds : 0;
  // Le dernier segment, très court, fausserait le pic : on l'ignore s'il dure moins d'1 s
  const full = segments.filter((s) => s.seconds >= 1);
  const peak = Math.max(average, ...full.map((s) => (s.bytes * 8) / s.seconds));
  return {
    average: Math.ceil(average),
    peak: Math.ceil(peak),
    bytes: totalBytes,
  };
}

/** Réécrit une playlist de variante pour que ses URI pointent vers le sous-dossier `<id>/`. */
export function prefixPlaylistUris(text: string, folder: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith('#EXT-X-MAP:')) {
        return line.replace(/URI="([^"]+)"/, `URI="${folder}/$1"`);
      }
      if (line && !line.startsWith('#')) return `${folder}/${line}`;
      return line;
    })
    .join('\n');
}

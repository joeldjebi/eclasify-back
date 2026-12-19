import {
  AUDIO_SAMPLE_RATE,
  MeasuredVariant,
  SEGMENT_SECONDS,
} from '../media/hls/hls-plan';

/**
 * Règles et arguments ffmpeg du doublage (fonctions pures, testées sans ffmpeg).
 * L'exécution est dans dubbing-engine.ts ; le principe HLS est décrit dans docs/doublage.md.
 */

export type DubLanguage = 'fr' | 'en';
export const DUB_LANGUAGES: DubLanguage[] = ['fr', 'en'];
export const DUB_LABELS: Record<DubLanguage, string> = {
  fr: 'Français',
  en: 'English',
};
export const isDubLanguage = (v: string): v is DubLanguage =>
  v === 'fr' || v === 'en';

/** Langue du message : fr ou en seulement (sinon pas de doublage). */
export function dubOriginalLanguage(
  language: string | null | undefined,
): DubLanguage | null {
  const base = (language ?? '').toLowerCase().split(/[-_]/)[0];
  return isDubLanguage(base) ? base : null;
}

export const MAX_OFFSET_MS = 30_000;
export const TOLERANCE_RATIO = 0.03;
export const TOLERANCE_MIN_SEC = 5;

/** Écart de durée accepté entre l'enregistrement et le média : le plus grand de ±3 % et ±5 s. */
export function durationTolerance(mediaSec: number): number {
  return Math.max(TOLERANCE_MIN_SEC, mediaSec * TOLERANCE_RATIO);
}

/** L'enregistrement a-t-il (à peu près) la durée du média ? */
export function checkDubDuration(
  dubSec: number,
  mediaSec: number,
): { ok: true } | { ok: false; message: string } {
  const tolerance = durationTolerance(mediaSec);
  if (Math.abs(dubSec - mediaSec) <= tolerance) return { ok: true };
  const fmt = (s: number) => {
    const m = Math.floor(s / 60);
    const r = Math.round(s % 60);
    return `${m} min ${String(r).padStart(2, '0')} s`;
  };
  return {
    ok: false,
    message: `La durée de l’enregistrement (${fmt(dubSec)}) est trop différente de celle du message (${fmt(mediaSec)}). Écart accepté : ${Math.round(tolerance)} s.`,
  };
}

/**
 * Filtre audio qui cale la voix sur la durée exacte du média :
 *  - décalage > 0 : la voix démarre plus tard (silence ajouté au début) ;
 *  - décalage < 0 : la voix démarre plus tôt (début coupé) ;
 *  - normalisation du volume (loudnorm), puis silence ajouté ou fin coupée pour durer `targetSec`.
 */
export function dubAudioFilter(offsetMs: number, targetSec: number): string {
  const t = targetSec.toFixed(3);
  const parts: string[] = [];
  if (offsetMs > 0) parts.push(`adelay=${Math.round(offsetMs)}:all=1`);
  else if (offsetMs < 0) {
    parts.push(
      `atrim=start=${(-offsetMs / 1000).toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
    );
  }
  parts.push(
    'loudnorm=I=-16:TP=-1.5:LRA=11',
    // loudnorm sort en 192 kHz
    `aresample=${AUDIO_SAMPLE_RATE}`,
    'aformat=channel_layouts=mono',
    `apad=whole_dur=${t}`,
    `atrim=end=${t}`,
  );
  return parts.join(',');
}

/** Voix calée et normalisée, en WAV mono (entrée de l'encodage HLS audio). */
export function buildConformArgs(
  input: string,
  output: string,
  offsetMs: number,
  targetSec: number,
  threads: number,
): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-nostats',
    '-threads',
    String(threads),
    '-i',
    input,
    '-vn',
    '-map',
    '0:a:0',
    '-af',
    dubAudioFilter(offsetMs, targetSec),
    '-c:a',
    'pcm_s16le',
    '-ar',
    String(AUDIO_SAMPLE_RATE),
    '-ac',
    '1',
    output,
  ];
}

/**
 * Variante vidéo SANS son : copie du flux image d'une variante HLS existante (aucun réencodage).
 * Les images clés tombent déjà toutes les 6 s : les segments restent alignés sur ceux de l'original.
 */
export function buildSilentRemuxArgs(
  inputPlaylist: string,
  outDir: string,
): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-nostats',
    '-i',
    inputPlaylist,
    '-map',
    '0:v:0',
    '-c:v',
    'copy',
    '-an',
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
    `${outDir}/seg_%05d.m4s`,
    `${outDir}/index.m3u8`,
  ];
}

/** Fichier hors-ligne doublé : image de la variante sans son + voix, sans réencodage. */
export function buildDubDownloadArgs(
  videoPlaylist: string | null,
  audioPlaylist: string,
  output: string,
): string[] {
  const args = ['-y', '-v', 'error'];
  if (videoPlaylist) {
    args.push('-i', videoPlaylist, '-i', audioPlaylist);
    args.push('-map', '0:v:0', '-map', '1:a:0');
  } else {
    args.push('-i', audioPlaylist, '-map', '0:a:0');
  }
  args.push('-c', 'copy', '-movflags', '+faststart', output);
  return args;
}

/** Variante vidéo sans son telle qu'enregistrée dans MediaFile.silentVariants (JSON). */
export interface SilentVariant {
  id: string;
  height: number | null;
  width: number | null;
  frameRate: number | null;
  /** Débit moyen / de pointe de l'image seule, bits/s */
  bitrate: number;
  peakBitrate: number;
  sizeBytes: number;
}

/** Variante audio d'une piste doublée (JSON de DubTrack.variants). */
export interface DubAudioVariant {
  id: 'light' | 'standard';
  bitrate: number;
  peakBitrate: number;
  sizeBytes: number;
  codecs: string;
  audioCodec: string;
}

/**
 * Préfixe des playlists d'image sans son (`silent-360p.m3u8`). Sous `{lang}-video/`, `{id}.m3u8`
 * est réservé à un master à une seule variante (image sans son + voix), pour les lecteurs qui
 * remplacent `master.m3u8` par `{id}.m3u8` (video_player Flutter, économie de data).
 */
export const SILENT_PREFIX = 'silent-';

const MASTER_HEAD = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-INDEPENDENT-SEGMENTS',
];

/**
 * Master vidéo d'une langue : variantes d'image sans son + UN SEUL groupe audio (la langue
 * demandée, DEFAULT=YES, AUTOSELECT=YES). Un lecteur qui ne sait pas choisir une piste joue donc
 * forcément cette langue. Débits = image + audio standard (le 64 kbps de l'original).
 */
export function buildDubVideoMaster(
  language: DubLanguage,
  silent: SilentVariant[],
  standard: Pick<DubAudioVariant, 'bitrate' | 'peakBitrate' | 'codecs'>,
  audioPlaylist = 'audio.m3u8',
): string {
  const silentName = (id: string) => `${SILENT_PREFIX}${id}.m3u8`;
  const lines = [
    ...MASTER_HEAD,
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="dub",NAME="${DUB_LABELS[language]}",LANGUAGE="${language}",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="1",URI="${audioPlaylist}"`,
  ];
  const sorted = [...silent].sort((a, b) => a.peakBitrate - b.peakBitrate);
  for (const v of sorted) {
    const attrs = [
      `BANDWIDTH=${v.peakBitrate + standard.peakBitrate}`,
      `AVERAGE-BANDWIDTH=${v.bitrate + standard.bitrate}`,
      ...(v.width && v.height ? [`RESOLUTION=${v.width}x${v.height}`] : []),
      ...(v.frameRate ? [`FRAME-RATE=${v.frameRate.toFixed(3)}`] : []),
      `CODECS="avc1.4d401f,${standard.codecs}"`,
      'AUDIO="dub"',
    ];
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(',')}`, silentName(v.id));
  }
  return `${lines.join('\n')}\n`;
}

/** Variantes audio mesurées, au format attendu par buildMasterPlaylist (master audio seul). */
export function dubAudioMeasured(
  variants: DubAudioVariant[],
): MeasuredVariant[] {
  return variants.map((v) => ({
    id: v.id,
    averageBandwidth: v.bitrate,
    bandwidth: v.peakBitrate,
    sizeBytes: v.sizeBytes,
    codecs: v.codecs,
  }));
}

/** Somme des durées (EXTINF) d'une playlist de variante. */
export function playlistDuration(text: string): number {
  let total = 0;
  for (const m of text.matchAll(/^#EXTINF:([\d.]+)/gm)) total += Number(m[1]);
  return total;
}

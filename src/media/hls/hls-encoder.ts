import { Logger } from '@nestjs/common';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HlsStatus,
  MediaKind,
  MediaStatus,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client';
import { StorageService } from '../../storage/storage.service';
import { hasFdkAac, runLowPriority } from './ffmpeg-runner';
import {
  AUDIO_LIGHT_ID,
  AUDIO_STANDARD_ID,
  buildEncodeArgs,
  buildMasterPlaylist,
  chooseLightAudio,
  DOWNLOAD_VIDEO_HEIGHT,
  EncodePlan,
  LightAudio,
  measureBitrates,
  MeasuredVariant,
  parseMediaPlaylist,
  planVideoRungs,
  prefixPlaylistUris,
  STANDARD_AUDIO_BITRATE,
  targetFps,
  VIDEO_LADDER,
} from './hls-plan';

export interface HlsSettings {
  lightAudioCodec: 'auto' | 'he-aac' | 'aac-lc';
  threads: number;
}

/** Variante telle qu'enregistrée dans MediaFile.hlsVariants (JSON). */
export interface StoredVariant {
  id: string;
  /** audio : dossier audio/ (audio seul) ; video : dossier video/ (image + audio 64 kbps) */
  set: 'audio' | 'video';
  height: number | null;
  width: number | null;
  /** Débit moyen réel, bits/s */
  bitrate: number;
  /** Débit de pointe (BANDWIDTH du master), bits/s */
  peakBitrate: number;
  sizeBytes: number;
  codecs: string;
  /** « he-aac » ou « aac-lc » pour les variantes audio seul */
  audioCodec?: string;
}

/** Motif court d'un échec : la sortie d'erreur d'ffmpeg si elle existe (reconnu aussi hors `instanceof Error`). */
function failureMessage(error: unknown): string {
  const e = error as { stderr?: unknown; message?: unknown } | null;
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim() : '';
  const message = typeof e?.message === 'string' ? e.message : '';
  return (stderr || message || 'Erreur inconnue').slice(-500);
}

export const IMMUTABLE = 'public, max-age=31536000, immutable';

interface Probe {
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  width: number;
  height: number;
  frameRate: string | undefined;
}

async function probeSource(path: string): Promise<Probe> {
  const { stdout } = await runLowPriority('ffprobe', [
    '-v',
    'error',
    // Sortie complète (format + flux) : la section `stream_side_data` de -show_entries n'existe
    // pas dans ffprobe 4.4 (Ubuntu 22.04) ; la rotation est lue dans side_data_list ou les tags.
    '-show_format',
    '-show_streams',
    '-of',
    'json',
    path,
  ]);
  const json = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: {
      codec_type: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      side_data_list?: { rotation?: number }[];
      tags?: { rotate?: string };
    }[];
  };
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  const rotation = Math.abs(
    Number(
      video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
        video?.tags?.rotate ??
        0,
    ),
  );
  const swap = rotation === 90 || rotation === 270;
  const avg = video?.avg_frame_rate;
  return {
    duration: Number(json.format?.duration ?? 0),
    hasVideo: Boolean(video?.width && video?.height),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    width: (swap ? video?.height : video?.width) ?? 0,
    height: (swap ? video?.width : video?.height) ?? 0,
    frameRate: avg && avg !== '0/0' ? avg : video?.r_frame_rate,
  };
}

export async function probeSize(
  path: string,
): Promise<{ width: number; height: number; fps: number }> {
  const { stdout } = await runLowPriority('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,avg_frame_rate',
    '-of',
    'json',
    path,
  ]);
  const s = (
    JSON.parse(stdout) as {
      streams: { width: number; height: number; avg_frame_rate: string }[];
    }
  ).streams[0];
  const [n, d] = s.avg_frame_rate.split('/').map(Number);
  return { width: s.width, height: s.height, fps: d ? n / d : n };
}

/**
 * Garde-fou : une variante audio doit être lisible (mono, fréquence connue). Un ffmpeg 4.4 avec
 * l'encodeur AAC natif et `-profile:a aac_he` « réussit » en produisant un fichier invalide
 * (0 canal, 96 kHz) : on ne publie jamais une variante dans cet état.
 */
export async function assertAudioReadable(playlist: string, id: string) {
  const { stdout } = await runLowPriority('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=channels,sample_rate',
    '-of',
    'json',
    playlist,
  ]);
  const stream = (
    JSON.parse(stdout) as {
      streams?: { channels?: number; sample_rate?: string }[];
    }
  ).streams?.[0];
  if (stream?.channels !== 1 || !(Number(stream.sample_rate) >= 8000)) {
    throw new Error(
      `Variante audio « ${id} » illisible (${JSON.stringify(stream ?? null)}).`,
    );
  }
}

/** Exécute `fn` sur chaque élément, `limit` à la fois (envois vers le stockage). */
export async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) await fn(items[next++]);
    },
  );
  await Promise.all(workers);
}

/**
 * Prépare le HLS d'un audio ou d'une vidéo : un seul passage ffmpeg (décodage unique de la
 * source), segments fMP4 de 6 s, master playlists, fichier léger pour le hors-ligne, envoi
 * vers le stockage puis enregistrement en base. Les fichiers MP4 / m4a existants ne sont pas touchés.
 *
 * Classe sans dépendance Nest : utilisée par l'API (file d'attente) et par le script de rattrapage.
 */
export class HlsConverter {
  private readonly logger = new Logger(HlsConverter.name);

  constructor(
    private readonly prisma: PrismaClient,
    private readonly storage: StorageService,
    private readonly settings: HlsSettings,
  ) {}

  /** Convertit un média ; `inputPath` évite de retélécharger la source si l'appelant l'a déjà. */
  async convert(
    mediaId: string,
    options: { inputPath?: string; force?: boolean } = {},
  ): Promise<void> {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        id: true,
        kind: true,
        status: true,
        originalPath: true,
        hlsStatus: true,
      },
    });
    if (!media || media.status !== MediaStatus.READY) return;
    if (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
      return;
    if (media.hlsStatus === HlsStatus.READY && !options.force) return;

    await this.prisma.mediaFile.update({
      where: { id: mediaId },
      data: { hlsStatus: HlsStatus.PROCESSING, hlsError: null },
    });
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-hls-'));
    try {
      let input = options.inputPath;
      if (!input) {
        input = join(dir, 'input');
        await this.storage.download(media.originalPath, input);
      }
      const base = media.originalPath.replace(/original[^/]*$/, '');
      const started = Date.now();
      const result = await this.encodeAndUpload(
        media.kind === MediaKind.VIDEO,
        input,
        dir,
        `${base}hls/`,
        `${base}download`,
      );
      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: {
          ...result,
          hlsStatus: HlsStatus.READY,
          hlsError: null,
          hlsReadyAt: new Date(),
        },
      });
      this.logger.log(
        `HLS prêt : ${mediaId} (${Math.round((Date.now() - started) / 1000)} s, ${Math.round(Number(result.hlsSizeBytes) / 1024 / 1024)} Mo)`,
      );
    } catch (error) {
      const message = failureMessage(error);
      this.logger.error(`Échec du HLS de ${mediaId} : ${message}`);
      // Le message reste publiable et lisible en MP4 / m4a
      await this.prisma.mediaFile.update({
        where: { id: mediaId },
        data: { hlsStatus: HlsStatus.FAILED, hlsError: message },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async lightAudio(): Promise<LightAudio> {
    return chooseLightAudio(this.settings.lightAudioCodec, await hasFdkAac());
  }

  private async encodeAndUpload(
    isVideo: boolean,
    input: string,
    dir: string,
    prefix: string,
    downloadBase: string,
  ) {
    const probe = await probeSource(input);
    if (!probe.hasAudio && !isVideo) {
      throw new Error('Aucune piste audio dans le fichier.');
    }
    const light = await this.lightAudio();
    const hasVideo = isVideo && probe.hasVideo;
    const fps = targetFps(probe.frameRate);
    const plan: EncodePlan = {
      rungs: hasVideo ? planVideoRungs(probe.height) : [],
      hasVideo,
      hasAudio: probe.hasAudio,
      fps,
      light,
      threads: this.settings.threads,
    };
    const out = join(dir, 'out');
    await mkdir(out, { recursive: true });
    const folders = [
      ...plan.rungs.map((r) => r.id),
      ...(plan.hasAudio ? [AUDIO_LIGHT_ID, AUDIO_STANDARD_ID] : []),
    ];
    for (const id of folders) await mkdir(join(out, id), { recursive: true });

    await runLowPriority('ffmpeg', buildEncodeArgs(plan, input, out));
    return this.collect(plan, out, dir, prefix, downloadBase, hasVideo);
  }

  /** Mesure les variantes, écrit les masters, prépare le fichier hors-ligne puis envoie le tout. */
  private async collect(
    plan: EncodePlan,
    out: string,
    dir: string,
    prefix: string,
    downloadBase: string,
    isVideo: boolean,
  ) {
    const stored: StoredVariant[] = [];
    const measured: Record<'audio' | 'video', MeasuredVariant[]> = {
      audio: [],
      video: [],
    };
    const uploads: { key: string; file: string; type: string }[] = [];

    const ids: { id: string; set: 'audio' | 'video'; height?: number }[] = [
      ...plan.rungs.map((r) => ({
        id: r.id,
        set: 'video' as const,
        height: r.height,
      })),
      ...(plan.hasAudio
        ? [
            { id: AUDIO_LIGHT_ID, set: 'audio' as const },
            { id: AUDIO_STANDARD_ID, set: 'audio' as const },
          ]
        : []),
    ];
    for (const v of ids) {
      const folder = join(out, v.id);
      const text = await readFile(join(folder, 'index.m3u8'), 'utf8');
      const parsed = parseMediaPlaylist(text);
      const sizes = await Promise.all(
        parsed.segments.map(async (s) => ({
          bytes: (await stat(join(folder, s.name))).size,
          seconds: s.seconds,
        })),
      );
      const initBytes = parsed.initName
        ? (await stat(join(folder, parsed.initName))).size
        : 0;
      const m = measureBitrates(sizes);
      const size =
        v.set === 'video' ? await probeSize(join(folder, 'index.m3u8')) : null;
      if (v.set === 'audio') {
        await assertAudioReadable(join(folder, 'index.m3u8'), v.id);
      }
      const light = v.id === AUDIO_LIGHT_ID;
      const audioCodec =
        v.set === 'audio' ? (light ? plan.light.codec : 'aac-lc') : undefined;
      const codecs =
        v.set === 'video'
          ? plan.hasAudio
            ? 'avc1.4d401f,mp4a.40.2'
            : 'avc1.4d401f'
          : light
            ? plan.light.codecs
            : 'mp4a.40.2';
      const dirKey = `${prefix}${v.set}/`;
      const mediaType = v.set === 'video' ? 'video/mp4' : 'audio/mp4';
      for (const s of parsed.segments) {
        uploads.push({
          key: `${dirKey}${v.id}/${s.name}`,
          file: join(folder, s.name),
          type: mediaType,
        });
      }
      if (parsed.initName) {
        uploads.push({
          key: `${dirKey}${v.id}/${parsed.initName}`,
          file: join(folder, parsed.initName),
          type: mediaType,
        });
      }
      const playlistFile = join(folder, 'variant.m3u8');
      await writeFile(playlistFile, prefixPlaylistUris(text, v.id));
      uploads.push({
        key: `${dirKey}${v.id}.m3u8`,
        file: playlistFile,
        type: 'application/vnd.apple.mpegurl',
      });

      measured[v.set].push({
        id: v.id,
        averageBandwidth: m.average,
        bandwidth: m.peak,
        sizeBytes: m.bytes + initBytes,
        codecs,
        width: size?.width,
        height: size?.height,
        frameRate: size?.fps,
      });
      stored.push({
        id: v.id,
        set: v.set,
        height: size?.height ?? null,
        width: size?.width ?? null,
        bitrate: m.average,
        peakBitrate: m.peak,
        sizeBytes: m.bytes + initBytes,
        codecs,
        audioCodec,
      });
    }

    // Masters playlists
    const masters: Record<string, string> = {};
    for (const set of ['audio', 'video'] as const) {
      if (measured[set].length === 0 || (set === 'video' && !isVideo)) continue;
      const file = join(dir, `${set}-master.m3u8`);
      await writeFile(file, buildMasterPlaylist(measured[set]));
      masters[set] = `${prefix}${set}/master.m3u8`;
      uploads.push({
        key: masters[set],
        file,
        type: 'application/vnd.apple.mpegurl',
      });
    }

    // Fichier léger pour le hors-ligne : copie sans réencodage de la variante la plus adaptée
    const download = await this.offlineFile(
      plan,
      out,
      dir,
      downloadBase,
      isVideo,
    );

    // Envoi : segments d'abord, puis playlists et masters (jamais de playlist qui pointe dans le vide)
    const isPlaylist = (u: { key: string }) => u.key.endsWith('.m3u8');
    await mapLimit(
      uploads.filter((u) => !isPlaylist(u)),
      6,
      (u) => this.storage.put(u.key, u.file, u.type, IMMUTABLE),
    );
    await mapLimit(uploads.filter(isPlaylist), 6, (u) =>
      this.storage.put(u.key, u.file, u.type, 'no-cache'),
    );
    await this.storage.put(
      download.key,
      download.file,
      download.type,
      IMMUTABLE,
    );

    const totalBytes = stored.reduce((s, v) => s + v.sizeBytes, 0);
    return {
      hlsPrefix: prefix,
      hlsMasterPath: isVideo ? masters.video : masters.audio,
      hlsAudioMasterPath: isVideo ? (masters.audio ?? null) : null,
      hlsVariants: stored as unknown as Prisma.InputJsonValue,
      hlsSizeBytes: BigInt(totalBytes),
      downloadPath: download.key,
      downloadSizeBytes: BigInt(download.size),
    };
  }

  private async offlineFile(
    plan: EncodePlan,
    out: string,
    dir: string,
    downloadBase: string,
    isVideo: boolean,
  ) {
    let variant: string;
    let ext: string;
    if (isVideo && plan.rungs.length > 0) {
      // Plus haute variante ≤ 360p (sinon la plus petite)
      const fit = plan.rungs.filter((r) => r.height <= DOWNLOAD_VIDEO_HEIGHT);
      variant = (fit.length ? fit[fit.length - 1] : plan.rungs[0]).id;
      ext = 'mp4';
    } else {
      variant = AUDIO_LIGHT_ID;
      ext = 'm4a';
    }
    const file = join(dir, `download.${ext}`);
    await runLowPriority('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      join(out, variant, 'index.m3u8'),
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      file,
    ]);
    return {
      key: `${downloadBase}.${ext}`,
      file,
      type: ext === 'mp4' ? 'video/mp4' : 'audio/mp4',
      size: (await stat(file)).size,
    };
  }

  /** Supprime les fichiers HLS d'un média (dossier hls/ et fichier hors-ligne). */
  async remove(prefix: string | null, downloadPath: string | null) {
    if (prefix) await this.storage.deletePrefix(prefix);
    if (downloadPath) await this.storage.delete(downloadPath);
  }
}

export { STANDARD_AUDIO_BITRATE, VIDEO_LADDER };

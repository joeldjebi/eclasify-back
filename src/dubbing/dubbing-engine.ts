import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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
import { Env } from '../config/env.validation';
import { MediaKind } from '../generated/prisma/client';
import { withConversionLock } from '../media/hls/conversion-lock';
import {
  ffmpegEncoders,
  hasFdkAac,
  runLowPriority,
} from '../media/hls/ffmpeg-runner';
import {
  assertAudioReadable,
  IMMUTABLE,
  mapLimit,
  probeSize,
  StoredVariant,
} from '../media/hls/hls-encoder';
import {
  AUDIO_LIGHT_ID,
  AUDIO_STANDARD_ID,
  buildEncodeArgs,
  chooseLightAudio,
  EncodePlan,
  measureBitrates,
  parseMediaPlaylist,
  prefixPlaylistUris,
  DOWNLOAD_VIDEO_HEIGHT,
} from '../media/hls/hls-plan';
import { StorageService } from '../storage/storage.service';
import {
  buildConformArgs,
  buildDubDownloadArgs,
  buildSilentRemuxArgs,
  DubAudioVariant,
  playlistDuration,
  SilentVariant,
} from './dubbing-rules';

export interface DubRenderInput {
  language: string;
  version: number;
  offsetMs: number;
  media: {
    id: string;
    kind: MediaKind;
    /** Dossier HLS du média (se termine par « / ») */
    hlsPrefix: string;
    hlsVariants: StoredVariant[];
    /** Variantes vidéo sans son déjà créées (null : à créer, une seule fois par média) */
    silentVariants: SilentVariant[] | null;
  };
  /** Clé de stockage de l'enregistrement fourni par l'église (doublage humain) */
  sourceKey?: string;
  /** Voix déjà fabriquée sur cette machine (doublage automatique) : utilisée à la place de sourceKey */
  sourceFile?: string;
}

export interface DubRenderResult {
  /** Dossier de stockage de la piste (se termine par « / ») */
  prefix: string;
  variants: DubAudioVariant[];
  sizeBytes: number;
  /** Durée de la piste calée (= durée du média) */
  renderedSec: number;
  download: { key: string; size: number } | null;
  /** Variantes vidéo sans son créées pendant ce traitement (null si elles existaient déjà) */
  newSilentVariants: SilentVariant[] | null;
}

/** Fabrication d'une piste doublée : ffmpeg + stockage en production, un faux moteur dans les tests. */
export interface DubbingEngine {
  /** ffmpeg disponible ? */
  isAvailable(): Promise<boolean>;
  render(input: DubRenderInput): Promise<DubRenderResult>;
}

export const DUBBING_ENGINE = Symbol('DUBBING_ENGINE');

const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';

/** Télécharge une variante HLS (playlist, fichier d'initialisation, segments) dans `dir`. */
export async function fetchVariant(
  storage: StorageService,
  keyPrefix: string,
  id: string,
  dir: string,
): Promise<string> {
  const text = await storage.readText(`${keyPrefix}${id}.m3u8`);
  const parsed = parseMediaPlaylist(text);
  await mkdir(join(dir, id), { recursive: true });
  const names = [
    ...(parsed.initName ? [parsed.initName] : []),
    ...parsed.segments.map((s) => s.name),
  ];
  // Les URI de la playlist stockée sont déjà « <id>/<fichier> », relatives à son dossier
  await mapLimit(names, 6, (name) =>
    storage.download(`${keyPrefix}${name}`, join(dir, name)),
  );
  const playlist = join(dir, `${id}.m3u8`);
  await writeFile(playlist, text);
  return playlist;
}

@Injectable()
export class FfmpegDubbingEngine implements DubbingEngine {
  constructor(
    private readonly storage: StorageService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async isAvailable(): Promise<boolean> {
    return (await ffmpegEncoders()).includes('aac');
  }

  /** Une seule conversion à la fois sur la machine (verrou partagé avec le HLS), priorité basse. */
  render(input: DubRenderInput): Promise<DubRenderResult> {
    return withConversionLock(
      () => this.renderLocked(input),
      this.config.get('MEDIA_LOCK_PATH', { infer: true }),
    );
  }

  private async renderLocked(input: DubRenderInput): Promise<DubRenderResult> {
    const { media } = input;
    const isVideo = media.kind === MediaKind.VIDEO;
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-dub-'));
    try {
      // 1. Image sans son (une seule fois par média) : copie du flux vidéo de chaque variante
      const silentLocal = new Map<string, string>();
      let newSilent: SilentVariant[] | null = null;
      const uploads: { key: string; file: string; type: string }[] = [];
      let silent = media.silentVariants;
      if (isVideo && !silent) {
        newSilent = await this.buildSilent(media, dir, silentLocal, uploads);
        silent = newSilent;
      }

      // 2. Durée exacte du média (somme des segments de la variante la plus légère)
      const target = await this.targetDuration(media, silent, silentLocal);

      // 3. Voix calée (décalage), normalisée, à la durée du média
      let source = input.sourceFile;
      if (!source) {
        if (!input.sourceKey) throw new Error('Aucune voix à doubler.');
        source = join(dir, 'source');
        await this.storage.download(input.sourceKey, source);
      }
      const wav = join(dir, 'voice.wav');
      const threads = this.config.get('FFMPEG_THREADS', { infer: true });
      await runLowPriority(
        'ffmpeg',
        buildConformArgs(source, wav, input.offsetMs, target, threads),
      );

      // 4. Mêmes variantes audio que l'original (légère + standard, segments de 6 s, fMP4)
      const light = chooseLightAudio(
        this.config.get('HLS_LIGHT_AUDIO_CODEC', { infer: true }),
        await hasFdkAac(),
      );
      const plan: EncodePlan = {
        rungs: [],
        hasVideo: false,
        hasAudio: true,
        fps: { expr: '25', value: 25 },
        light,
        threads,
      };
      const out = join(dir, 'out');
      for (const id of [AUDIO_LIGHT_ID, AUDIO_STANDARD_ID]) {
        await mkdir(join(out, id), { recursive: true });
      }
      await runLowPriority('ffmpeg', buildEncodeArgs(plan, wav, out));

      const prefix = `${media.hlsPrefix}dub/${input.language}/v${input.version}/`;
      const variants: DubAudioVariant[] = [];
      let renderedSec = 0;
      for (const id of [AUDIO_LIGHT_ID, AUDIO_STANDARD_ID] as const) {
        const folder = join(out, id);
        const text = await readFile(join(folder, 'index.m3u8'), 'utf8');
        const parsed = parseMediaPlaylist(text);
        await assertAudioReadable(join(folder, 'index.m3u8'), id);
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
        if (id === AUDIO_STANDARD_ID) renderedSec = playlistDuration(text);
        variants.push({
          id,
          bitrate: m.average,
          peakBitrate: m.peak,
          sizeBytes: m.bytes + initBytes,
          codecs: id === AUDIO_LIGHT_ID ? light.codecs : 'mp4a.40.2',
          audioCodec: id === AUDIO_LIGHT_ID ? light.codec : 'aac-lc',
        });
        const type = 'audio/mp4';
        for (const name of [
          ...parsed.segments.map((s) => s.name),
          ...(parsed.initName ? [parsed.initName] : []),
        ]) {
          uploads.push({
            key: `${prefix}${id}/${name}`,
            file: join(folder, name),
            type,
          });
        }
        const playlist = join(folder, 'variant.m3u8');
        await writeFile(playlist, prefixPlaylistUris(text, id));
        uploads.push({
          key: `${prefix}${id}.m3u8`,
          file: playlist,
          type: PLAYLIST_TYPE,
        });
      }
      if (Math.abs(renderedSec - target) > 1) {
        throw new Error(
          `Durée de la piste calée incorrecte (${renderedSec.toFixed(1)} s au lieu de ${target.toFixed(1)} s).`,
        );
      }

      // 5. Fichier hors-ligne de cette langue : image 360p sans son + voix, sans réencodage
      const download = await this.offlineFile(
        input,
        silent,
        silentLocal,
        join(out, AUDIO_LIGHT_ID, 'index.m3u8'),
        join(out, AUDIO_STANDARD_ID, 'index.m3u8'),
        dir,
        prefix,
      );
      if (download) {
        uploads.push({
          key: download.key,
          file: download.file,
          type: download.type,
        });
      }

      // 6. Envoi : segments d'abord, puis playlists
      const isPlaylist = (u: { key: string }) => u.key.endsWith('.m3u8');
      await mapLimit(
        uploads.filter((u) => !isPlaylist(u)),
        6,
        (u) => this.storage.put(u.key, u.file, u.type, IMMUTABLE),
      );
      await mapLimit(uploads.filter(isPlaylist), 6, (u) =>
        this.storage.put(u.key, u.file, u.type, 'no-cache'),
      );

      return {
        prefix,
        variants,
        sizeBytes: variants.reduce((s, v) => s + v.sizeBytes, 0),
        renderedSec,
        download: download ? { key: download.key, size: download.size } : null,
        newSilentVariants: newSilent,
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Remux (copie, sans réencodage) du flux image de chaque variante vidéo de l'original. */
  private async buildSilent(
    media: DubRenderInput['media'],
    dir: string,
    local: Map<string, string>,
    uploads: { key: string; file: string; type: string }[],
  ): Promise<SilentVariant[]> {
    const rungs = media.hlsVariants.filter((v) => v.set === 'video');
    if (rungs.length === 0) {
      throw new Error('Aucune variante vidéo HLS à doubler.');
    }
    const result: SilentVariant[] = [];
    for (const rung of rungs) {
      const src = join(dir, 'src');
      const playlist = await fetchVariant(
        this.storage,
        `${media.hlsPrefix}video/`,
        rung.id,
        src,
      );
      const folder = join(dir, 'silent', rung.id);
      await mkdir(folder, { recursive: true });
      await runLowPriority('ffmpeg', buildSilentRemuxArgs(playlist, folder));
      await rm(join(src, rung.id), { recursive: true, force: true });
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
      const size = await probeSize(join(folder, 'index.m3u8'));
      const base = `${media.hlsPrefix}silent/`;
      for (const name of [
        ...parsed.segments.map((s) => s.name),
        ...(parsed.initName ? [parsed.initName] : []),
      ]) {
        uploads.push({
          key: `${base}${rung.id}/${name}`,
          file: join(folder, name),
          type: 'video/mp4',
        });
      }
      const variantFile = join(folder, 'variant.m3u8');
      await writeFile(variantFile, prefixPlaylistUris(text, rung.id));
      uploads.push({
        key: `${base}${rung.id}.m3u8`,
        file: variantFile,
        type: PLAYLIST_TYPE,
      });
      local.set(rung.id, join(folder, 'index.m3u8'));
      result.push({
        id: rung.id,
        height: size.height,
        width: size.width,
        frameRate: size.fps,
        bitrate: m.average,
        peakBitrate: m.peak,
        sizeBytes: m.bytes + initBytes,
      });
    }
    return result;
  }

  /** Durée du média : somme des segments (précise à la milliseconde, contrairement à durationSec). */
  private async targetDuration(
    media: DubRenderInput['media'],
    silent: SilentVariant[] | null,
    silentLocal: Map<string, string>,
  ): Promise<number> {
    const local = silent?.length ? silentLocal.get(silent[0].id) : undefined;
    if (local) {
      const localTotal = playlistDuration(await readFile(local, 'utf8'));
      if (localTotal > 0) return localTotal;
    }
    const key =
      media.kind === MediaKind.VIDEO && silent?.length
        ? `${media.hlsPrefix}silent/${silent[0].id}.m3u8`
        : `${media.hlsPrefix}audio/${AUDIO_STANDARD_ID}.m3u8`;
    const total = playlistDuration(await this.storage.readText(key));
    if (!(total > 0)) throw new Error('Durée du média introuvable.');
    return total;
  }

  private async offlineFile(
    input: DubRenderInput,
    silent: SilentVariant[] | null,
    silentLocal: Map<string, string>,
    lightPlaylist: string,
    standardPlaylist: string,
    dir: string,
    prefix: string,
  ) {
    const isVideo = input.media.kind === MediaKind.VIDEO;
    let video: string | null = null;
    if (isVideo && silent?.length) {
      // Même choix que l'original : plus haute variante ≤ 360p, sinon la plus petite
      const sorted = [...silent].sort(
        (a, b) => (a.height ?? 0) - (b.height ?? 0),
      );
      const fit = sorted.filter(
        (v) => (v.height ?? 0) <= DOWNLOAD_VIDEO_HEIGHT,
      );
      const pick = fit.length ? fit[fit.length - 1] : sorted[0];
      video =
        silentLocal.get(pick.id) ??
        (await fetchVariant(
          this.storage,
          `${input.media.hlsPrefix}silent/`,
          pick.id,
          join(dir, 'dl'),
        ));
    }
    const ext = isVideo ? 'mp4' : 'm4a';
    const file = join(dir, `download.${ext}`);
    try {
      await runLowPriority(
        'ffmpeg',
        buildDubDownloadArgs(
          video,
          isVideo ? standardPlaylist : lightPlaylist,
          file,
        ),
      );
    } catch {
      return null; // le hors-ligne retombe sur l'original ; la piste reste publiable
    }
    return {
      key: `${prefix}download.${ext}`,
      file,
      type: isVideo ? 'video/mp4' : 'audio/mp4',
      size: (await stat(file)).size,
    };
  }
}

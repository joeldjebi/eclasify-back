import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { Env } from '../../config/env.validation';
import { DubStatus, HlsStatus, MediaKind } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import {
  buildDubVideoMaster,
  SILENT_PREFIX,
  DUB_LABELS,
  DubAudioVariant,
  dubAudioMeasured,
  SilentVariant,
} from '../../dubbing/dubbing-rules';
import type { StoredVariant } from './hls-encoder';
import { buildMasterPlaylist } from './hls-plan';

/** Champs d'un MediaFile utiles pour présenter la lecture HLS (à ajouter aux `select`). */
export const hlsPlaybackSelect = {
  id: true,
  kind: true,
  hlsStatus: true,
  hlsMasterPath: true,
  hlsAudioMasterPath: true,
  hlsVariants: true,
  downloadPath: true,
  downloadSizeBytes: true,
} as const;

export interface HlsPlaybackMedia {
  id: string;
  kind: MediaKind;
  hlsStatus: HlsStatus | null;
  hlsMasterPath: string | null;
  hlsAudioMasterPath: string | null;
  hlsVariants: unknown;
  downloadPath: string | null;
  downloadSizeBytes: bigint | null;
}

export type HlsSet = 'audio' | 'video';

interface DubbedMedia {
  hlsPrefix: string;
  silentVariants: unknown;
  dubTracks?: Array<{
    status: DubStatus;
    published: boolean;
    storagePrefix: string | null;
    variants: unknown;
  }>;
}

/** Réponse d'une playlist : texte, et sa version gzip (les playlists d'un message de 3 h pèsent plusieurs centaines de Ko). */
export interface PlaylistBody {
  text: Buffer;
  gzip: Buffer | null;
}

const MAX_CACHE_ENTRIES = 120;
/** Les URL des segments sont arrondies à l'heure : mêmes URL pendant une heure, donc cache navigateur et lecteur. */
const URL_WINDOW_SECONDS = 3600;
/**
 * Segments servis par le cache du serveur au début de chaque variante (avec le fichier
 * d'initialisation) : ~12 s de lecture, le temps que le lecteur charge la suite depuis le stockage.
 */
const CACHED_FIRST_SEGMENTS = 2;

/**
 * Lecture HLS avec un bucket privé : l'API sert elle-même les playlists, derrière un jeton
 * court lié au média, et réécrit chaque URI de segment en URL signée du stockage.
 *
 *   hlsUrl = {PUBLIC_API_URL}/api/v1/hls/{jeton}/{audio|video}/master.m3u8
 *   variante = …/{audio|video}/{id}.m3u8        (relative au master, le jeton suit)
 *   segments = URL signées Wasabi (valables HLS_SEGMENT_URL_TTL_HOURS, stables à l'heure près)
 */
@Injectable()
export class HlsPlaylistService {
  private readonly secret: string;
  private readonly tokenTtl: number;
  private readonly segmentTtl: number;
  private readonly apiUrl: string;
  /** Cache LRU : texte brut des playlists stockées, et playlists déjà signées (par fenêtre d'une heure) */
  private readonly cache = new Map<string, PlaylistBody>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = createHmac('sha256', config.getOrThrow('JWT_ACCESS_SECRET'))
      .update('hls-playlist-token')
      .digest('base64');
    this.tokenTtl =
      config.get('HLS_PLAYLIST_TOKEN_TTL_MINUTES', { infer: true }) * 60;
    this.segmentTtl =
      config.get('HLS_SEGMENT_URL_TTL_HOURS', { infer: true }) * 3600;
    this.apiUrl = config
      .get('PUBLIC_API_URL', { infer: true })
      .replace(/\/+$/, '');
  }

  // ── Jeton ──

  private sign(payload: string): string {
    return createHmac('sha256', this.secret)
      .update(payload)
      .digest('base64url');
  }

  /**
   * Jeton lié au média ; stable pendant une fenêtre pour que l'URL de la playlist reste cacheable.
   * Un jeton « aperçu » (délivré à l'église authentifiée) ouvre aussi les pistes doublées non publiées.
   */
  issueToken(mediaId: string, now = Date.now(), preview = false): string {
    const window = Math.min(URL_WINDOW_SECONDS, Math.floor(this.tokenTtl / 6));
    const start = Math.floor(now / 1000 / window) * window;
    const payload = `${mediaId}.${start + this.tokenTtl}${preview ? '.p' : ''}`;
    return `${Buffer.from(payload).toString('base64url')}.${this.sign(payload)}`;
  }

  /** Identifiant du média si le jeton est authentique et non expiré. */
  verifyToken(token: string, now = Date.now()): string | null {
    return this.parseToken(token, now)?.mediaId ?? null;
  }

  parseToken(
    token: string,
    now = Date.now(),
  ): { mediaId: string; preview: boolean } | null {
    const [body, signature] = token.split('.');
    if (!body || !signature) return null;
    const payload = Buffer.from(body, 'base64url').toString();
    const expected = Buffer.from(this.sign(payload));
    const actual = Buffer.from(signature);
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      return null;
    }
    const [mediaId, expires, flag] = payload.split('.');
    if (!mediaId || !(Number(expires) > now / 1000)) return null;
    return { mediaId, preview: flag === 'p' };
  }

  // ── Contrat envoyé aux clients ──

  /**
   * Champs de lecture HLS d'un enseignement, à ajouter à côté de `streamUrl` / `videoUrl`
   * (qui restent inchangés). Tout est null tant que le HLS n'est pas prêt.
   */
  async present(media: HlsPlaybackMedia | null | undefined) {
    const empty = {
      hlsUrl: null,
      audioHlsUrl: null,
      downloadUrl: null,
      downloadSize: null,
      hlsQualities: null,
    };
    if (!media || media.hlsStatus !== HlsStatus.READY || !media.hlsMasterPath) {
      return empty;
    }
    const isVideo = media.hlsMasterPath.includes('/video/');
    const token = this.issueToken(media.id);
    const url = (set: HlsSet) =>
      `${this.apiUrl}/api/v1/hls/${token}/${set}/master.m3u8`;
    const variants = (media.hlsVariants as StoredVariant[] | null) ?? [];
    return {
      hlsUrl: url(isVideo ? 'video' : 'audio'),
      audioHlsUrl: isVideo && media.hlsAudioMasterPath ? url('audio') : null,
      downloadUrl: media.downloadPath
        ? await this.storage.signedUrl(media.downloadPath)
        : null,
      downloadSize:
        media.downloadSizeBytes !== null
          ? Number(media.downloadSizeBytes)
          : null,
      hlsQualities: variants.map((v) => ({
        id: v.id,
        type: v.set,
        height: v.height,
        bitrate: v.bitrate,
        peakBitrate: v.peakBitrate,
        sizeBytes: v.sizeBytes,
        codec: v.audioCodec ?? 'h264',
      })),
    };
  }

  /**
   * Versions audio d'un message (contrat « audioTracks ») : l'original d'abord, avec exactement
   * les URL des champs existants, puis les pistes doublées publiées et prêtes.
   * `[]` si le message n'a pas de média lisible.
   */
  async audioTracks(
    media: (HlsPlaybackMedia & { silentVariants?: unknown }) | null | undefined,
    playback: Awaited<ReturnType<HlsPlaylistService['present']>>,
    originalLanguage: string,
    hasPlayableMedia: boolean,
    dubs: Array<{
      language: string;
      /** HUMAN ou AI ; absent = HUMAN */
      source?: string;
      downloadPath: string | null;
      downloadSizeBytes: bigint | null;
    }>,
  ) {
    if (!media || !hasPlayableMedia) return [];
    const isVideo = media.kind === MediaKind.VIDEO;
    const language = originalLanguage.toLowerCase().slice(0, 2);
    const label = (l: string) =>
      DUB_LABELS[l as 'fr' | 'en'] ?? l.toUpperCase();
    const tracks = [
      {
        language,
        label: label(language),
        original: true,
        dubbed: false,
        /** Voix de synthèse : les apps affichent « Doublage automatique » */
        automatic: false,
        hlsUrl: playback.hlsUrl,
        audioHlsUrl: playback.audioHlsUrl,
        downloadUrl: playback.downloadUrl,
        downloadSize: playback.downloadSize,
      },
    ];
    if (media.hlsStatus !== HlsStatus.READY) return tracks;
    for (const dub of dubs) {
      tracks.push({
        language: dub.language,
        label: label(dub.language),
        original: false,
        dubbed: true,
        automatic: dub.source === 'AI',
        hlsUrl: this.dubUrl(
          media.id,
          dub.language,
          isVideo ? 'video' : 'audio',
        ),
        // Comme l'original : le master audio seul n'est proposé qu'avec une vidéo
        audioHlsUrl: isVideo
          ? this.dubUrl(media.id, dub.language, 'audio')
          : null,
        downloadUrl: dub.downloadPath
          ? await this.storage.signedUrl(dub.downloadPath)
          : null,
        downloadSize:
          dub.downloadSizeBytes !== null ? Number(dub.downloadSizeBytes) : null,
      });
    }
    return tracks;
  }

  /** Master HLS d'une langue doublée : `video` (image sans son + voix) ou `audio` (voix seule). */
  dubUrl(
    mediaId: string,
    language: string,
    set: HlsSet,
    preview = false,
  ): string {
    const token = this.issueToken(mediaId, Date.now(), preview);
    return `${this.apiUrl}/api/v1/hls/${token}/${language}-${set}/master.m3u8`;
  }

  // ── Playlists servies ──

  private remember(key: string, body: PlaylistBody) {
    this.cache.delete(key);
    this.cache.set(key, body);
    if (this.cache.size > MAX_CACHE_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
  }

  private pack(text: string): PlaylistBody {
    const buffer = Buffer.from(text);
    return {
      text: buffer,
      gzip: buffer.length > 1024 ? gzipSync(buffer, { level: 9 }) : null,
    };
  }

  /**
   * Playlist (master ou variante) du média désigné par le jeton. Les URI des segments sont
   * remplacés par des URL signées du stockage.
   */
  async playlist(
    token: string,
    set: string,
    file: string,
  ): Promise<PlaylistBody> {
    const parsedToken = this.parseToken(token);
    if (!parsedToken) throw new ForbiddenException('Lien invalide ou expiré.');
    const { mediaId, preview } = parsedToken;
    const setMatch = /^(?:(fr|en)-)?(audio|video)$/.exec(set);
    if (!setMatch || !/^[a-z0-9-]+\.m3u8$/.test(file)) {
      throw new NotFoundException();
    }
    const dubLanguage = setMatch[1];
    const kind = setMatch[2] as HlsSet;
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        hlsStatus: true,
        hlsPrefix: true,
        hlsVariants: true,
        silentVariants: true,
        dubTracks: dubLanguage ? { where: { language: dubLanguage } } : false,
      },
    });
    if (!media || media.hlsStatus !== HlsStatus.READY || !media.hlsPrefix) {
      throw new NotFoundException();
    }
    const name = file.replace(/\.m3u8$/, '');
    if (dubLanguage) {
      return this.dubPlaylist(
        media as DubbedMedia,
        dubLanguage,
        kind,
        name,
        preview,
      );
    }
    const variants = (media.hlsVariants as StoredVariant[] | null) ?? [];
    if (
      name !== 'master' &&
      !variants.some((v) => v.id === name && v.set === set)
    ) {
      throw new NotFoundException();
    }
    const key = `${media.hlsPrefix}${set}/${file}`;
    // Master : texte tel que stocké (URI relatives). Variante : segments signés, cache par fenêtre
    const windowId = Math.floor(Date.now() / 1000 / URL_WINDOW_SECONDS);
    const cacheKey = name === 'master' ? key : `${key}@${windowId}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.remember(cacheKey, cached);
      return cached;
    }
    let raw: string;
    try {
      raw = await this.readStored(key);
    } catch {
      throw new NotFoundException();
    }
    const body = this.pack(
      name === 'master'
        ? raw
        : await this.signUris(raw, `${media.hlsPrefix}${set}/`),
    );
    this.remember(cacheKey, body);
    return body;
  }

  /**
   * Playlists d'une langue doublée (`fr-video`, `en-audio`…), générées à la demande :
   *  - master vidéo : variantes d'image sans son + un seul groupe audio (la langue) ;
   *  - master audio : variantes légère et standard de la voix ;
   *  - variantes : segments signés, comme pour l'original.
   * Piste non publiée : seulement avec un jeton d'aperçu (église).
   */
  private async dubPlaylist(
    media: DubbedMedia,
    language: string,
    kind: HlsSet,
    name: string,
    preview: boolean,
  ): Promise<PlaylistBody> {
    const track = media.dubTracks?.[0];
    if (
      !track ||
      track.status !== DubStatus.READY ||
      !track.storagePrefix ||
      (!track.published && !preview)
    ) {
      throw new NotFoundException();
    }
    const audio = (track.variants as DubAudioVariant[] | null) ?? [];
    const silent = (media.silentVariants as SilentVariant[] | null) ?? [];
    const standard = audio.find((v) => v.id === 'standard');
    if (name === 'master') {
      if (kind === 'audio') {
        if (audio.length === 0) throw new NotFoundException();
        return this.pack(buildMasterPlaylist(dubAudioMeasured(audio)));
      }
      if (!standard || silent.length === 0) throw new NotFoundException();
      return this.pack(
        buildDubVideoMaster(language as 'fr' | 'en', silent, standard),
      );
    }
    // `{lang}-video/{id}.m3u8` (id d'une variante) : master à UNE variante, image + voix
    if (kind === 'video' && name !== 'audio') {
      const rung = silent.find((v) => v.id === name);
      if (rung && standard) {
        return this.pack(
          buildDubVideoMaster(language as 'fr' | 'en', [rung], standard),
        );
      }
    }
    let key: string;
    let dirKey: string;
    if (kind === 'audio' && audio.some((v) => v.id === name)) {
      key = `${track.storagePrefix}${name}.m3u8`;
      dirKey = track.storagePrefix;
    } else if (kind === 'video' && name === 'audio' && standard) {
      key = `${track.storagePrefix}standard.m3u8`;
      dirKey = track.storagePrefix;
    } else if (
      kind === 'video' &&
      name.startsWith(SILENT_PREFIX) &&
      silent.some((v) => v.id === name.slice(SILENT_PREFIX.length))
    ) {
      dirKey = `${media.hlsPrefix}silent/`;
      key = `${dirKey}${name.slice(SILENT_PREFIX.length)}.m3u8`;
    } else {
      throw new NotFoundException();
    }
    const windowId = Math.floor(Date.now() / 1000 / URL_WINDOW_SECONDS);
    const cacheKey = `${key}@${windowId}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.remember(cacheKey, cached);
      return cached;
    }
    let raw: string;
    try {
      raw = await this.readStored(key);
    } catch {
      throw new NotFoundException();
    }
    const body = this.pack(await this.signUris(raw, dirKey));
    this.remember(cacheKey, body);
    return body;
  }

  /**
   * Playlist stockée : par le cache des médias du serveur quand il est actif (une playlist ne
   * change jamais une fois écrite ; un redémarrage de l'API ne repasse plus par le stockage),
   * sinon directement depuis le stockage.
   */
  private async readStored(key: string): Promise<string> {
    const cache = this.storage.mediaCache;
    if (cache?.handles(key)) {
      try {
        return await readFile(await cache.file(key), 'utf8');
      } catch {
        // Cache indisponible : lecture directe
      }
    }
    return this.storage.readText(key);
  }

  /**
   * Réécrit les URI (segments, fichier d'initialisation) d'une playlist en URL signées. Le
   * fichier d'initialisation et les [CACHED_FIRST_SEGMENTS] premiers segments passent par le
   * cache du serveur (démarrage de la lecture sans attendre le stockage), la suite par le stockage.
   */
  private async signUris(text: string, dirKey: string): Promise<string> {
    const cache = this.storage.mediaCache;
    const sign = (rel: string, early: boolean) => {
      const key = `${dirKey}${rel}`;
      return early && cache?.handles(key)
        ? Promise.resolve(cache.url(key, this.segmentTtl, URL_WINDOW_SECONDS))
        : this.storage.signedUrl(key, this.segmentTtl, URL_WINDOW_SECONDS);
    };
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    let segments = 0;
    for (const line of lines) {
      const map = /^(#EXT-X-MAP:.*URI=")([^"]+)(".*)$/.exec(line);
      if (map) {
        out.push(`${map[1]}${await sign(map[2], true)}${map[3]}`);
      } else if (line && !line.startsWith('#')) {
        out.push(await sign(line.trim(), segments++ < CACHED_FIRST_SEGMENTS));
      } else {
        out.push(line);
      }
    }
    return out.join('\n');
  }
}

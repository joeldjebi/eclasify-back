import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Env } from '../../config/env.validation';
import { HlsStatus, MediaKind } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import type { StoredVariant } from './hls-encoder';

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

/** Réponse d'une playlist : texte, et sa version gzip (les playlists d'un message de 3 h pèsent plusieurs centaines de Ko). */
export interface PlaylistBody {
  text: Buffer;
  gzip: Buffer | null;
}

const MAX_CACHE_ENTRIES = 120;
/** Les URL des segments sont arrondies à l'heure : mêmes URL pendant une heure, donc cache navigateur et lecteur. */
const URL_WINDOW_SECONDS = 3600;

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

  /** Jeton lié au média ; stable pendant une fenêtre pour que l'URL de la playlist reste cacheable. */
  issueToken(mediaId: string, now = Date.now()): string {
    const window = Math.min(URL_WINDOW_SECONDS, Math.floor(this.tokenTtl / 6));
    const start = Math.floor(now / 1000 / window) * window;
    const payload = `${mediaId}.${start + this.tokenTtl}`;
    return `${Buffer.from(payload).toString('base64url')}.${this.sign(payload)}`;
  }

  /** Identifiant du média si le jeton est authentique et non expiré. */
  verifyToken(token: string, now = Date.now()): string | null {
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
    const [mediaId, expires] = payload.split('.');
    if (!mediaId || !(Number(expires) > now / 1000)) return null;
    return mediaId;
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
    const mediaId = this.verifyToken(token);
    if (!mediaId) throw new ForbiddenException('Lien invalide ou expiré.');
    if (
      (set !== 'audio' && set !== 'video') ||
      !/^[a-z0-9]+\.m3u8$/.test(file)
    ) {
      throw new NotFoundException();
    }
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: { hlsStatus: true, hlsPrefix: true, hlsVariants: true },
    });
    if (!media || media.hlsStatus !== HlsStatus.READY || !media.hlsPrefix) {
      throw new NotFoundException();
    }
    const name = file.replace(/\.m3u8$/, '');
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
      raw = await this.storage.readText(key);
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

  /** Réécrit les URI (segments, fichier d'initialisation) d'une playlist en URL signées. */
  private async signUris(text: string, dirKey: string): Promise<string> {
    const sign = (rel: string) =>
      this.storage.signedUrl(
        `${dirKey}${rel}`,
        this.segmentTtl,
        URL_WINDOW_SECONDS,
      );
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    for (const line of lines) {
      const map = /^(#EXT-X-MAP:.*URI=")([^"]+)(".*)$/.exec(line);
      if (map) {
        out.push(`${map[1]}${await sign(map[2])}${map[3]}`);
      } else if (line && !line.startsWith('#')) {
        out.push(await sign(line.trim()));
      } else {
        out.push(line);
      }
    }
    return out.join('\n');
  }
}

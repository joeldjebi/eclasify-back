import { LivePlatform } from '../generated/prisma/client';

export interface ParsedLiveLink {
  platform: LivePlatform;
  /** Lien normalisé (https, sans espaces) */
  url: string;
  /** Identifiant de la vidéo YouTube (null pour Facebook et TikTok) */
  videoId: string | null;
}

export const PLATFORM_LABELS: Record<LivePlatform, string> = {
  YOUTUBE: 'YouTube',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(www|m|web|mobile)\./, '');
}

function parseYoutube(url: URL): string | null {
  const host = hostOf(url);
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = parts[0] ?? null;
  } else if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (
      parts[0] === 'live' ||
      parts[0] === 'embed' ||
      parts[0] === 'shorts'
    )
      id = parts[1] ?? null;
  } else {
    return null;
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

function isFacebookVideo(url: URL): boolean {
  const host = hostOf(url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'fb.watch') return parts.length >= 1;
  if (host !== 'facebook.com') return false;
  // facebook.com/<page>/videos/<id>, facebook.com/<page>/videos/<titre>/<id>
  const videos = parts.indexOf('videos');
  if (videos >= 1 && parts.length > videos + 1) return true;
  // facebook.com/watch/?v=<id>, facebook.com/watch/live/?v=<id>
  if (parts[0] === 'watch' && /^\d+$/.test(url.searchParams.get('v') ?? ''))
    return true;
  return false;
}

function isTiktokLive(url: URL): boolean {
  if (hostOf(url) !== 'tiktok.com') return false;
  const parts = url.pathname.split('/').filter(Boolean);
  return (
    parts.length >= 2 &&
    /^@[A-Za-z0-9._]{2,24}$/.test(parts[0]) &&
    parts[1] === 'live'
  );
}

/**
 * Reconnaît un lien de live collé par l'église : YouTube (watch, youtu.be, live/…),
 * Facebook (…/videos/…, watch/?v=…, fb.watch) ou TikTok (@compte/live).
 * Renvoie null si le lien n'est pas reconnu.
 */
export function parseLiveLink(raw: string): ParsedLiveLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return null;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  url.protocol = 'https:';
  url.hash = '';
  const youtubeId = parseYoutube(url);
  if (youtubeId)
    return {
      platform: LivePlatform.YOUTUBE,
      url: url.toString(),
      videoId: youtubeId,
    };
  if (isFacebookVideo(url))
    return {
      platform: LivePlatform.FACEBOOK,
      url: url.toString(),
      videoId: null,
    };
  if (isTiktokLive(url)) {
    url.search = '';
    return {
      platform: LivePlatform.TIKTOK,
      url: url.toString(),
      videoId: null,
    };
  }
  return null;
}

/** Lien du lecteur intégré (null pour TikTok, qui ne propose pas de lecteur pour les lives). */
export function embedUrlFor(live: {
  platform: LivePlatform;
  url: string;
  videoId: string | null;
}): string | null {
  switch (live.platform) {
    case LivePlatform.YOUTUBE:
      return live.videoId
        ? `https://www.youtube.com/embed/${live.videoId}`
        : null;
    case LivePlatform.FACEBOOK:
      return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(live.url)}`;
    default:
      return null;
  }
}

/** Message bienveillant quand le lien n'est pas reconnu. */
export const UNRECOGNIZED_LINK_MESSAGE =
  "Ce lien n'est pas reconnu. Collez le lien du live tel qu'il apparaît sur YouTube (youtube.com/watch… ou youtu.be/…), Facebook (…/videos/… ou fb.watch/…) ou TikTok (tiktok.com/@compte/live).";

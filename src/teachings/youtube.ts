import { BadRequestException } from '@nestjs/common';
import { LivePlatform } from '../generated/prisma/client';
import { parseLiveLink } from '../lives/live-links';

/**
 * Enseignement YouTube : la vidéo reste sur YouTube et se lit avec le lecteur officiel
 * intégré (aucun téléchargement : conforme aux conditions de YouTube). Pas de hors ligne,
 * de doublage ni de sous-titres Eclesify pour ces messages.
 */

export const YOUTUBE_LINK_MESSAGE =
  "Ce lien YouTube n'est pas reconnu. Collez le lien de la vidéo (youtube.com/watch?v=… ou youtu.be/…).";

/** Identifiant de la vidéo d'un lien YouTube (watch, youtu.be, shorts, live, embed), sinon null. */
export function youtubeVideoIdOf(raw: string): string | null {
  const parsed = parseLiveLink(raw);
  return parsed?.platform === LivePlatform.YOUTUBE ? parsed.videoId : null;
}

/** Vrai si le lien pointe vers YouTube (même s'il ne désigne pas une vidéo précise). */
export function isYoutubeHost(raw: string): boolean {
  try {
    const host = new URL(
      /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`,
    ).hostname
      .toLowerCase()
      .replace(/^(www|m|music)\./, '');
    return host === 'youtube.com' || host === 'youtu.be';
  } catch {
    return false;
  }
}

/** Identifiant à enregistrer : null pour retirer, 400 si le lien n'est pas une vidéo YouTube. */
export function requireYoutubeVideoId(raw: string | null): string | null {
  if (raw === null || !raw.trim()) return null;
  const id = youtubeVideoIdOf(raw);
  if (!id) throw new BadRequestException(YOUTUBE_LINK_MESSAGE);
  return id;
}

export const youtubeWatchUrl = (id: string) =>
  `https://www.youtube.com/watch?v=${id}`;

/**
 * Miniature publique de YouTube (480×360, toujours disponible). Une vidéo 16:9 y est
 * cadrée avec des bandes noires en haut et en bas : un recadrage 16:9 au centre les retire.
 */
export const youtubeThumbnailUrl = (id: string) =>
  `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

/** Durée remontée par le lecteur : prise en compte une seule fois, entre 10 s et 12 h. */
export function acceptableExternalDuration(sec: unknown): number | null {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return null;
  const rounded = Math.round(sec);
  return rounded >= 10 && rounded <= 12 * 3600 ? rounded : null;
}

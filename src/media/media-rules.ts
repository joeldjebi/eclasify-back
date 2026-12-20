import { MediaKind } from '../generated/prisma/client';

const MB = 1024 * 1024;

/** Types acceptés et taille maximale par nature de fichier. */
export const MEDIA_RULES: Record<
  MediaKind,
  { mimeTypes: string[]; maxBytes: number }
> = {
  VIDEO: {
    mimeTypes: [
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'video/x-matroska',
      'video/x-m4v',
    ],
    maxBytes: 1024 * MB,
  },
  AUDIO: {
    mimeTypes: [
      'audio/mpeg',
      'audio/mp3',
      'audio/mp4',
      'audio/x-m4a',
      'audio/aac',
      'audio/wav',
      'audio/x-wav',
      'audio/ogg',
      'audio/webm',
      'audio/flac',
    ],
    maxBytes: 300 * MB,
  },
  IMAGE: {
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxBytes: 5 * MB,
  },
  DOCUMENT: {
    mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
    maxBytes: 10 * MB,
  },
};

export const MAX_UPLOAD_BYTES = Math.max(
  ...Object.values(MEDIA_RULES).map((r) => r.maxBytes),
);

/** Vérifie la signature binaire des images et PDF (le type annoncé ne suffit pas). */
export function matchesMagicBytes(mimeType: string, head: Buffer): boolean {
  const startsWith = (bytes: number[], offset = 0) =>
    bytes.every((b, i) => head[offset + i] === b);
  switch (mimeType) {
    case 'image/jpeg':
      return startsWith([0xff, 0xd8, 0xff]);
    case 'image/png':
      return startsWith([0x89, 0x50, 0x4e, 0x47]);
    case 'image/webp':
      return (
        startsWith([0x52, 0x49, 0x46, 0x46]) &&
        startsWith([0x57, 0x45, 0x42, 0x50], 8)
      );
    case 'application/pdf':
      return startsWith([0x25, 0x50, 0x44, 0x46]);
    default:
      return true; // les audios sont vérifiés par ffprobe pendant le traitement
  }
}

/** Marge tolérée entre la durée mesurée à l'envoi et celle mesurée après conversion. */
export const DURATION_TOLERANCE_SEC = 5;

/** Motif enregistré sur un média refusé après conversion (durée au-delà de la limite). */
export const MAX_DURATION_ERROR = 'Durée maximale dépassée';

export class MaxDurationExceededError extends Error {
  constructor() {
    super(MAX_DURATION_ERROR);
  }
}

/**
 * Durée mesurée après conversion au regard de la limite fixée à l'envoi (serviteurs de Dieu) :
 * au-delà de la limite + 5 s, le média est refusé. Sans limite (null), rien à contrôler.
 */
export function assertWithinMaxDuration(
  durationSec: number,
  maxDurationSec: number | null | undefined,
) {
  if (maxDurationSec == null) return;
  if (durationSec > maxDurationSec + DURATION_TOLERANCE_SEC) {
    throw new MaxDurationExceededError();
  }
}

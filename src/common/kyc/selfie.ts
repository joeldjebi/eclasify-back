import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MediaKind } from '../../generated/prisma/client';
import { matchesMagicBytes, MEDIA_RULES } from '../../media/media-rules';
import { readHead } from '../../media/media.service';

const run = promisify(execFile);

/** Plus grand côté du selfie enregistré, en pixels (réencodé en JPEG, sans métadonnées EXIF). */
export const SELFIE_MAX_SIDE = 1280;
/** Durée de validité du lien de lecture du selfie montré au Super Admin. */
export const SELFIE_URL_TTL_SECONDS = 120;

/** Numéro de pièce masqué : seuls les 4 derniers caractères restent visibles. */
export function maskIdNumber(value: string): string {
  const compact = value.replace(/\s+/g, '');
  if (compact.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(compact.length - 4, 8))}${compact.slice(-4)}`;
}

/**
 * Contrôle le selfie envoyé (type, poids, contenu réel) puis le réencode en JPEG dans `dir`
 * (taille bornée, métadonnées retirées). Renvoie le chemin du fichier prêt et sa taille.
 */
export async function prepareSelfie(
  file: Express.Multer.File | undefined,
  dir: string,
): Promise<{ path: string; size: number }> {
  if (!file) throw new BadRequestException('Ajoutez votre selfie.');
  const rules = MEDIA_RULES[MediaKind.IMAGE];
  if (!rules.mimeTypes.includes(file.mimetype)) {
    throw new BadRequestException(
      'Format non accepté : JPEG, PNG ou WebP uniquement.',
    );
  }
  if (file.size > rules.maxBytes) {
    throw new PayloadTooLargeException('Photo trop lourde : 5 Mo maximum.');
  }
  if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
    throw new BadRequestException(
      'Le contenu du fichier ne correspond pas à son type.',
    );
  }
  const output = join(dir, 'selfie.jpg');
  try {
    await run('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      file.path,
      '-vf',
      `scale='min(${SELFIE_MAX_SIDE},iw)':'min(${SELFIE_MAX_SIDE},ih)':force_original_aspect_ratio=decrease`,
      '-frames:v',
      '1',
      '-q:v',
      '3',
      output,
    ]);
  } catch {
    throw new BadRequestException('Image illisible ou corrompue.');
  }
  const { size } = await stat(output);
  return { path: output, size };
}

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { StorageService } from '../storage/storage.service';

const run = promisify(execFile);

/**
 * Images d'illustration (« pochettes ») dérivées, en JPEG :
 * - carrée 1000×1000 : audio, séries, mini-lecteur, écran verrouillé ;
 * - 16:9 1280×720 : vignettes et affiche des vidéos.
 * Les commandes ffmpeg restent compatibles avec ffmpeg 4.4 (Ubuntu 22.04).
 */
export const COVER_SQUARE_SIZE = 1000;
export const COVER_WIDE_WIDTH = 1280;
export const COVER_WIDE_HEIGHT = 720;

/** Position de l'image extraite d'une vidéo : vers 10 % de sa durée. */
export const VIDEO_THUMBNAIL_AT = 0.1;

export type CoverPaths = {
  thumbnailPath: string;
  thumbnailSquarePath: string;
};

/**
 * Recadre au centre et redimensionne une image vers un JPEG de taille fixe.
 * La transparence (PNG, WebP) est posée sur un fond blanc ; le réencodage
 * retire les métadonnées (EXIF, position GPS).
 */
async function renderJpeg(
  input: string,
  output: string,
  width: number,
  height: number,
): Promise<void> {
  await run('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-filter_complex',
    `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,` +
      `crop=${width}:${height},setsar=1,format=rgba[fg];` +
      `color=c=white:s=${width}x${height}[bg];[bg][fg]overlay=shortest=1`,
    '-frames:v',
    '1',
    '-q:v',
    '3', // qualité JPEG d'environ 85
    '-map_metadata',
    '-1',
    output,
  ]);
}

/** Produit la version carrée et la version 16:9 d'une image locale, dans [dir]. */
export async function renderCoverVariants(
  input: string,
  dir: string,
): Promise<{ square: string; wide: string }> {
  const square = join(dir, 'thumbnail-square.jpg');
  const wide = join(dir, 'thumbnail-wide.jpg');
  await renderJpeg(input, square, COVER_SQUARE_SIZE, COVER_SQUARE_SIZE);
  await renderJpeg(input, wide, COVER_WIDE_WIDTH, COVER_WIDE_HEIGHT);
  return { square, wide };
}

/**
 * Extrait une image représentative d'une vidéo locale vers [output] (PNG) :
 * à 10 % de la durée, le filtre `thumbnail` choisit la plus représentative
 * des ~2 secondes suivantes (évite les images noires de transition).
 */
export async function extractVideoFrame(
  input: string,
  durationSec: number,
  output: string,
): Promise<void> {
  const at = Math.max(0, durationSec * VIDEO_THUMBNAIL_AT);
  await run('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-ss',
    at.toFixed(2),
    '-i',
    input,
    '-map',
    '0:v:0',
    '-vf',
    'thumbnail=50',
    '-frames:v',
    '1',
    output,
  ]);
}

/** Dossier de stockage d'un média (« …/media/<id>/ »), d'après le chemin de l'original. */
export function mediaBasePath(originalPath: string): string {
  const base = originalPath.replace(/original[^/]*$/, '');
  return base === originalPath ? `${originalPath}.` : base;
}

/** Envoie les deux versions dans le stockage, à côté de l'original ; renvoie leurs chemins. */
export async function storeCoverVariants(
  storage: StorageService,
  originalPath: string,
  files: { square: string; wide: string },
): Promise<CoverPaths> {
  const base = mediaBasePath(originalPath);
  const paths: CoverPaths = {
    thumbnailSquarePath: `${base}thumbnail-square.jpg`,
    thumbnailPath: `${base}thumbnail-wide.jpg`,
  };
  await storage.put(paths.thumbnailSquarePath, files.square, 'image/jpeg');
  await storage.put(paths.thumbnailPath, files.wide, 'image/jpeg');
  return paths;
}

/** Miniatures d'une vidéo locale déjà lisible (pendant le traitement ou le rattrapage). */
export async function createVideoThumbnails(
  storage: StorageService,
  originalPath: string,
  videoFile: string,
  durationSec: number,
): Promise<CoverPaths> {
  const dir = await mkdtemp(join(tmpdir(), 'eclesify-thumb-'));
  try {
    const frame = join(dir, 'frame.png');
    await extractVideoFrame(videoFile, durationSec, frame);
    return await storeCoverVariants(
      storage,
      originalPath,
      await renderCoverVariants(frame, dir),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Versions carrée et 16:9 d'une image déjà dans le stockage (l'original est conservé). */
export async function createImageVariants(
  storage: StorageService,
  originalPath: string,
): Promise<CoverPaths> {
  const dir = await mkdtemp(join(tmpdir(), 'eclesify-cover-'));
  try {
    const input = join(dir, `original${extname(originalPath)}`);
    await storage.download(originalPath, input);
    return await storeCoverVariants(
      storage,
      originalPath,
      await renderCoverVariants(input, dir),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Affiche verticale (films, documentaires, dramas) : 2:3. */
export const POSTER_WIDTH = 800;
export const POSTER_HEIGHT = 1200;

/** Affiche verticale d'une image déjà dans le stockage, recadrée au centre ; renvoie son chemin. */
export async function createPosterVariant(
  storage: StorageService,
  originalPath: string,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'eclesify-poster-'));
  try {
    const input = join(dir, `original${extname(originalPath)}`);
    await storage.download(originalPath, input);
    const output = join(dir, 'thumbnail-poster.jpg');
    await renderJpeg(input, output, POSTER_WIDTH, POSTER_HEIGHT);
    const path = `${mediaBasePath(originalPath)}thumbnail-poster.jpg`;
    await storage.put(path, output, 'image/jpeg');
    return path;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

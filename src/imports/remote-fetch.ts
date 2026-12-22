import { createWriteStream } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { extname } from 'node:path';
import { MediaKind } from '../generated/prisma/client';

/**
 * Téléchargements pour l'import : uniquement http(s), jamais vers le réseau interne du serveur
 * (adresses privées, boucle locale, métadonnées du fournisseur), redirections contrôlées une à une,
 * taille plafonnée pendant le transfert.
 */

/** Erreur montrée telle quelle au pasteur (en français). `retryable` : vaut la peine de réessayer. */
export class ImportError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

export interface FetchOptions {
  allowPrivate: boolean;
  timeoutMs: number;
}

const MAX_REDIRECTS = 5;

/** Adresse IP interdite : privée, boucle locale, lien local, multidiffusion, réservée. */
export function isBlockedIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // lien local, métadonnées des fournisseurs cloud
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isBlockedIp(v6.slice(7));
  return (
    v6 === '::' ||
    v6 === '::1' ||
    v6.startsWith('fc') ||
    v6.startsWith('fd') ||
    v6.startsWith('fe8') ||
    v6.startsWith('fe9') ||
    v6.startsWith('fea') ||
    v6.startsWith('feb') ||
    v6.startsWith('ff')
  );
}

/** Lien valide (http/https, hôte public) ; sinon ImportError lisible. */
export async function assertPublicUrl(
  raw: string,
  allowPrivate: boolean,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ImportError('Ce lien n’est pas valide.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ImportError('Seuls les liens http et https sont acceptés.');
  }
  if (url.username || url.password) {
    throw new ImportError('Ce lien n’est pas accepté.');
  }
  if (allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [host]
    : await lookup(host, { all: true, verbatim: true })
        .then((list) => list.map((a) => a.address))
        .catch(() => {
          throw new ImportError(
            'Ce site est introuvable. Vérifiez le lien.',
            true,
          );
        });
  if (!addresses.length || addresses.some(isBlockedIp)) {
    throw new ImportError('Ce lien n’est pas accepté.');
  }
  return url;
}

/**
 * Lien de partage → lien de téléchargement direct :
 * Dropbox (?dl=1) et Google Drive (fichier partagé « Tous les utilisateurs disposant du lien »).
 */
export function directDownloadUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  const host = url.hostname.toLowerCase();
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    url.searchParams.set('dl', '1');
    return url.toString();
  }
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const id =
      /\/file\/d\/([\w-]{10,})/.exec(url.pathname)?.[1] ??
      url.searchParams.get('id');
    if (id && /^[\w-]{10,}$/.test(id)) {
      return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
    }
  }
  return url.toString();
}

/** GET avec redirections vérifiées une à une (chaque saut doit rester public). */
async function safeGet(
  raw: string,
  opts: FetchOptions,
  signal: AbortSignal,
  accept: string,
): Promise<{ response: Response; finalUrl: URL }> {
  let url = await assertPublicUrl(raw, opts.allowPrivate);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': 'Eclesify-Import/1.0', accept },
      });
    } catch (error) {
      if (signal.aborted) {
        throw new ImportError('Le téléchargement a pris trop de temps.', true);
      }
      throw new ImportError(
        `Le site ne répond pas (${String((error as Error).message ?? error).slice(0, 80)}).`,
        true,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new ImportError('Redirection invalide.');
      url = await assertPublicUrl(
        new URL(location, url).toString(),
        opts.allowPrivate,
      );
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ImportError(
        response.status === 404 || response.status === 410
          ? 'Fichier introuvable à cette adresse.'
          : response.status === 401 || response.status === 403
            ? 'Accès refusé : le fichier doit être public (partagé à « Tous les utilisateurs disposant du lien »).'
            : `Le site a répondu une erreur (HTTP ${response.status}).`,
        response.status >= 500 || response.status === 429,
      );
    }
    return { response, finalUrl: url };
  }
  throw new ImportError('Trop de redirections.');
}

/** Texte (flux RSS) de [maxBytes] au plus. */
export async function fetchText(
  raw: string,
  opts: FetchOptions,
  maxBytes = 15 * 1024 * 1024,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const { response } = await safeGet(
      raw,
      opts,
      controller.signal,
      'application/rss+xml, application/xml, text/xml, */*',
    );
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > maxBytes) {
        controller.abort();
        throw new ImportError('Ce flux est trop volumineux.');
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    clearTimeout(timer);
  }
}

const EXT_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Type d'un fichier distant : en-tête (s'il est précis), sinon extension, sinon type annoncé. */
export function detectMime(
  contentType: string | null,
  name: string,
  hint?: string | null,
): string | null {
  const header = contentType?.split(';')[0].trim().toLowerCase() ?? '';
  const generic =
    !header ||
    header === 'application/octet-stream' ||
    header === 'binary/octet-stream' ||
    header === 'application/download' ||
    header === 'application/force-download';
  if (!generic) return header === 'audio/x-mpeg' ? 'audio/mpeg' : header;
  return EXT_MIME[extname(name).toLowerCase()] ?? hint?.toLowerCase() ?? null;
}

/** Nature du média d'après son type (audio, vidéo, image), sinon null. */
export function kindOfMime(mime: string | null): MediaKind | null {
  if (!mime) return null;
  if (mime.startsWith('audio/')) return MediaKind.AUDIO;
  if (mime.startsWith('video/')) return MediaKind.VIDEO;
  if (mime.startsWith('image/')) return MediaKind.IMAGE;
  return null;
}

/** Nom de fichier lisible tiré de l'en-tête ou du lien. */
export function fileNameOf(url: URL, disposition: string | null): string {
  const fromHeader =
    /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1] ??
    /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1];
  if (fromHeader) {
    try {
      return decodeURIComponent(fromHeader).slice(0, 200);
    } catch {
      return fromHeader.slice(0, 200);
    }
  }
  const last = url.pathname.split('/').filter(Boolean).pop() ?? 'fichier';
  try {
    return decodeURIComponent(last).slice(0, 200);
  } catch {
    return last.slice(0, 200);
  }
}

export interface Downloaded {
  path: string;
  size: number;
  mimetype: string | null;
  originalname: string;
}

/**
 * Télécharge [raw] dans [dest] : refuse une page web, coupe au-delà de [maxBytes(mime)].
 * [hintMime] : type annoncé par le flux (balise enclosure).
 */
export async function download(
  raw: string,
  dest: string,
  opts: FetchOptions,
  maxBytes: (mime: string | null) => number,
  hintMime?: string | null,
): Promise<Downloaded> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const { response, finalUrl } = await safeGet(
      directDownloadUrl(raw),
      opts,
      controller.signal,
      '*/*',
    );
    const name = fileNameOf(
      finalUrl,
      response.headers.get('content-disposition'),
    );
    const mime = detectMime(
      response.headers.get('content-type'),
      name,
      hintMime,
    );
    if (mime === 'text/html' || mime?.startsWith('text/')) {
      await response.body?.cancel();
      throw new ImportError(
        'Ce lien mène à une page web, pas à un fichier audio ou vidéo. Pour Google Drive ou Dropbox, partagez le fichier (et non le dossier) à « Tous les utilisateurs disposant du lien ».',
      );
    }
    const limit = maxBytes(mime);
    const announced = Number(response.headers.get('content-length') ?? 0);
    if (announced > limit) {
      await response.body?.cancel();
      throw new ImportError(
        `Fichier trop lourd : ${Math.round(limit / 1024 / 1024)} Mo maximum.`,
      );
    }
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > limit) {
          done(
            new ImportError(
              `Fichier trop lourd : ${Math.round(limit / 1024 / 1024)} Mo maximum.`,
            ),
          );
          return;
        }
        done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as never),
        counter,
        createWriteStream(dest),
      );
    } catch (error) {
      if (error instanceof ImportError) throw error;
      if (controller.signal.aborted) {
        throw new ImportError('Le téléchargement a pris trop de temps.', true);
      }
      throw new ImportError('Le téléchargement a été interrompu.', true);
    }
    return { path: dest, size, mimetype: mime, originalname: name };
  } finally {
    clearTimeout(timer);
  }
}

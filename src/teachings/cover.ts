import { MediaKind, Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import { youtubeThumbnailUrl } from './youtube';

/**
 * Image d'illustration (« pochette ») d'un enseignement ou d'une série, choisie côté
 * serveur pour que toutes les applications affichent la même chose.
 *
 * Contrat exposé :
 * - `coverUrl` : image carrée (1000×1000) — audio, séries, mini-lecteur, écran verrouillé ;
 * - `coverWideUrl` : image 16:9 (1280×720) — vignettes et affiche des vidéos ; `null` quand
 *   seule une image carrée existe (logo) : l'app pose alors `coverUrl` sur un fond coloré ;
 * - `coverSource` : origine de l'image — 'teaching' | 'series' | 'video' | 'logo', ou `null`
 *   (aucune image : l'app affiche sa couverture générée, couleur + titre).
 * Les liens sont signés et expirent : ne jamais les enregistrer.
 */
export type CoverSource = 'teaching' | 'series' | 'video' | 'logo';

export type ResolvedCover = {
  coverUrl: string | null;
  coverWideUrl: string | null;
  coverSource: CoverSource | null;
};

/** Champs d'une image de couverture (original + versions recadrées). */
export const coverImageSelect = {
  originalPath: true,
  thumbnailPath: true,
  thumbnailSquarePath: true,
} satisfies Prisma.MediaFileSelect;

/** Champs du média d'un enseignement utiles à la miniature vidéo. */
export const videoThumbnailSelect = {
  kind: true,
  thumbnailPath: true,
  thumbnailSquarePath: true,
} satisfies Prisma.MediaFileSelect;

type CoverImage = {
  originalPath: string;
  thumbnailPath: string | null;
  thumbnailSquarePath: string | null;
};

type VideoThumbnail = {
  kind: MediaKind;
  thumbnailPath: string | null;
  thumbnailSquarePath: string | null;
};

export type CoverCandidates = {
  /** Couverture propre à l'enseignement */
  teaching?: CoverImage | null;
  /** Couverture de sa série (ou de la série elle-même) */
  series?: CoverImage | null;
  /** Média vidéo dont une image a été extraite */
  video?: VideoThumbnail | null;
  /** Vidéo YouTube de l'enseignement : sa miniature publique */
  youtubeVideoId?: string | null;
  /** Logo du ministère, déjà présenté en lien de lecture */
  logoUrl?: string | null;
};

export const NO_COVER: ResolvedCover = {
  coverUrl: null,
  coverWideUrl: null,
  coverSource: null,
};

/** Vrai si ce média vidéo a une miniature utilisable. */
export const hasVideoThumbnail = (media: VideoThumbnail | null | undefined) =>
  Boolean(
    media &&
    media.kind === MediaKind.VIDEO &&
    (media.thumbnailPath || media.thumbnailSquarePath),
  );

/**
 * Ordre de secours : couverture de l'enseignement → couverture de la série →
 * image extraite de la vidéo (ou miniature YouTube) → logo du ministère → aucune.
 */
export async function resolveCover(
  storage: StorageService,
  candidates: CoverCandidates,
): Promise<ResolvedCover> {
  const sign = (path: string | null) =>
    path ? storage.signedUrl(path) : Promise.resolve(null);

  const fromImage = async (
    image: CoverImage,
    source: CoverSource,
  ): Promise<ResolvedCover> => ({
    // Image envoyée avant le recadrage automatique : l'original sert aux deux formats
    coverUrl: await sign(image.thumbnailSquarePath ?? image.originalPath),
    coverWideUrl: await sign(image.thumbnailPath ?? image.originalPath),
    coverSource: source,
  });

  if (candidates.teaching) return fromImage(candidates.teaching, 'teaching');
  if (candidates.series) return fromImage(candidates.series, 'series');
  const video = candidates.video;
  if (video && hasVideoThumbnail(video)) {
    return {
      coverUrl: await sign(video.thumbnailSquarePath ?? video.thumbnailPath),
      coverWideUrl: await sign(video.thumbnailPath),
      coverSource: 'video',
    };
  }
  if (candidates.youtubeVideoId) {
    const url = youtubeThumbnailUrl(candidates.youtubeVideoId);
    return { coverUrl: url, coverWideUrl: url, coverSource: 'video' };
  }
  if (candidates.logoUrl) {
    return {
      coverUrl: candidates.logoUrl,
      coverWideUrl: null,
      coverSource: 'logo',
    };
  }
  return NO_COVER;
}

/** Champs d'une affiche verticale (films, documentaires, dramas). */
export const posterImageSelect = {
  thumbnailPosterPath: true,
} satisfies Prisma.MediaFileSelect;

type PosterImage = { thumbnailPosterPath: string | null };

/** Affiche verticale (2:3) : celle du contenu, sinon celle de sa série (drama), sinon null. */
export async function resolvePoster(
  storage: StorageService,
  candidates: { teaching?: PosterImage | null; series?: PosterImage | null },
): Promise<string | null> {
  const path =
    candidates.teaching?.thumbnailPosterPath ??
    candidates.series?.thumbnailPosterPath;
  return path ? storage.signedUrl(path) : null;
}

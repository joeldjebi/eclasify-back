import { CommentStatus, Prisma } from '../generated/prisma/client';

/** Règles des commentaires (pures, testées unitairement). */

export const COMMENT_MAX_LENGTH = 1000;
/** Liens autorisés dans un commentaire */
export const COMMENT_MAX_LINKS = 2;
/** Délai pendant lequel l'auteur peut modifier son commentaire */
export const COMMENT_EDIT_WINDOW_MS = 15 * 60_000;
/** Un commentaire identique du même fidèle sur le même enseignement est refusé pendant ce délai */
export const COMMENT_DUPLICATE_WINDOW_MS = 60_000;
/** Limites de publication par fidèle */
export const COMMENT_RATE_LIMITS = [
  { windowMs: 60_000, max: 5, label: 'minute' },
  { windowMs: 3_600_000, max: 30, label: 'heure' },
] as const;
/** Signalements distincts (en attente) au-delà desquels un commentaire est masqué automatiquement */
export const COMMENT_AUTO_HIDE_REPORTS = 3;
export const AUTO_HIDDEN_REASON =
  'Masqué automatiquement après plusieurs signalements (en attente de vérification).';
/** Texte affiché à la place d'un commentaire supprimé qui a des réponses */
export const DELETED_COMMENT_BODY = 'Commentaire supprimé';

const LINK_PATTERN = /\b(?:https?:\/\/|www\.)\S+/gi;

/** Nombre de liens (http://, https://, www.) dans un texte. */
export function countLinks(text: string): number {
  return text.match(LINK_PATTERN)?.length ?? 0;
}

/**
 * Nom affiché de l'auteur : « Prénom Nom » pour l'équipe de l'église (prédicateur, staff),
 * « Prénom N. » pour les autres fidèles ; « Fidèle » si le profil est vide.
 */
export function commentAuthorName(
  u: { firstName: string | null; lastName: string | null },
  full: boolean,
): string {
  const first = u.firstName?.trim() ?? '';
  const last = u.lastName?.trim() ?? '';
  if (full) return [first, last].filter(Boolean).join(' ') || 'Fidèle';
  if (first && last) return `${first} ${last.charAt(0).toUpperCase()}.`;
  return first || last || 'Fidèle';
}

/**
 * Commentaires comptés sur une fiche d'enseignement : visibles, principaux ou réponses
 * (une réponse sous un commentaire masqué ne compte pas).
 */
export const countedComments = {
  status: CommentStatus.VISIBLE,
  OR: [
    { parentId: null },
    { parent: { status: { not: CommentStatus.HIDDEN } } },
  ],
} satisfies Prisma.CommentWhereInput;

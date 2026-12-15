/**
 * Langues d'Eclesify (V1 : français et anglais).
 *
 * - Langue de l'interface (`AppLanguage`) : celle des messages et des données de référence
 *   (thèmes, besoins, pays) renvoyés par l'API.
 * - Langue d'un contenu (`ContentLanguage`) : celle dans laquelle un message ou une série
 *   a été prêché. Les contenus des églises ne sont jamais traduits.
 *
 * Ajouter une langue : l'ajouter ici, puis ses traductions (colonnes *_en → table dédiée
 * si les langues se multiplient) et ses messages (src/common/errors).
 */
export const APP_LANGUAGES = ['fr', 'en'] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: AppLanguage = 'fr';

/** Langues acceptées pour un enseignement ou une série. */
export const CONTENT_LANGUAGES = ['fr', 'en'] as const;
export type ContentLanguage = (typeof CONTENT_LANGUAGES)[number];

export function isAppLanguage(value: unknown): value is AppLanguage {
  return (
    typeof value === 'string' &&
    (APP_LANGUAGES as readonly string[]).includes(value)
  );
}

/** Code de langue d'une étiquette (« en-GB » → « en »), en minuscules. */
function primaryTag(tag: string): string {
  return tag.trim().split(/[-_;]/)[0].toLowerCase();
}

/**
 * En-tête Accept-Language → langue, ou null si l'en-tête est absent ou vide.
 * On retient la première langue prise en charge (par ordre de préférence `q`) :
 * `en` si c'est l'anglais, sinon `fr` (« de-DE, en » → en ; « es » → fr).
 */
export function languageFromAcceptLanguage(
  header: string | undefined | null,
): AppLanguage | null {
  if (!header || !header.trim()) return null;
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return {
        tag: primaryTag(tag),
        weight: Number.isFinite(weight) ? weight : 0,
        index,
      };
    })
    .filter((l) => l.tag && l.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  if (ranked.length === 0) return null;
  const supported = ranked.find((l) => isAppLanguage(l.tag));
  return supported?.tag === 'en' ? 'en' : DEFAULT_LANGUAGE;
}

/**
 * Langue d'une requête, par ordre de priorité :
 * 1. le paramètre `?lang=fr|en` ;
 * 2. l'en-tête Accept-Language ;
 * 3. la langue du compte connecté (`users.locale`) ;
 * 4. le français.
 */
export function resolveLanguage(sources: {
  query?: unknown;
  acceptLanguage?: string | null;
  userLocale?: string | null;
}): AppLanguage {
  const query: unknown = Array.isArray(sources.query)
    ? (sources.query as unknown[])[0]
    : sources.query;
  if (typeof query === 'string' && isAppLanguage(query.toLowerCase())) {
    return query.toLowerCase() as AppLanguage;
  }
  return (
    languageFromAcceptLanguage(sources.acceptLanguage) ??
    (isAppLanguage(sources.userLocale) ? sources.userLocale : DEFAULT_LANGUAGE)
  );
}

/** Texte traduit s'il existe (non vide), sinon le texte français. */
export function translated(
  lang: AppLanguage,
  fr: string,
  en: string | null | undefined,
): string {
  return lang === 'en' && en?.trim() ? en : fr;
}

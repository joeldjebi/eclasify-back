import { AppLanguage, translated } from './language';

/**
 * Données de référence traduites (thèmes, besoins, pays) : les réponses publiques gardent
 * les mêmes champs (`name`, `label`, `shortLabel`) dans la langue de la requête ; une
 * traduction vide retombe sur le français. Les colonnes `*En` ne sont pas exposées.
 */

/** Champs à sélectionner pour présenter un thème traduit. */
export const localizedThemeSelect = {
  id: true,
  slug: true,
  name: true,
  nameEn: true,
  iconKey: true,
} as const;

/** `{ name, nameEn, ...rest }` → `{ name (traduit), ...rest }`. */
export function localizeName<T extends { name: string; nameEn: string | null }>(
  row: T,
  lang: AppLanguage,
): Omit<T, 'nameEn'> & { name: string } {
  const { nameEn, ...rest } = row;
  return { ...rest, name: translated(lang, row.name, nameEn) };
}

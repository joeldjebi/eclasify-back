import { Transform } from 'class-transformer';

/** Sens de tri accepté par les listes du back-office. */
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/**
 * « true » / « false » d'une chaîne de requête vers un booléen
 * (toute autre valeur est laissée telle quelle et refusée par @IsBoolean).
 */
export function QueryBoolean() {
  return Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  );
}

/** Recherche insensible à la casse : chaque mot doit apparaître dans l'un des champs. */
export function searchWords(search?: string): string[] {
  return (search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
}

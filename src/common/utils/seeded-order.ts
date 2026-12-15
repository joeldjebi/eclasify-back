import { createHash } from 'node:crypto';

/** Graine d'ordre aléatoire envoyée par l'app : lettres, chiffres, « - » et « _ ». */
export const SEED_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const rank = (id: string, seed: string) =>
  createHash('md5').update(`${id}:${seed}`).digest('hex');

/**
 * Mélange stable : la même graine donne toujours le même ordre,
 * ce qui garde la pagination cohérente (ni doublon ni oubli d'une page à l'autre).
 */
export function seededShuffle<T extends { id: string }>(
  items: T[],
  seed: string,
): T[] {
  return items
    .map((item) => ({ item, key: rank(item.id, seed) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item);
}

/**
 * Page d'une liste en ordre aléatoire stable : mélange tous les identifiants
 * correspondants, découpe la page, puis charge les lignes dans cet ordre.
 */
export async function seededPage<T extends { id: string }>(
  ids: { id: string }[],
  seed: string,
  page: { skip: number; take: number },
  load: (ids: string[]) => Promise<T[]>,
): Promise<T[]> {
  const pageIds = seededShuffle(ids, seed)
    .slice(page.skip, page.skip + page.take)
    .map((r) => r.id);
  if (pageIds.length === 0) return [];
  const rows = await load(pageIds);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return pageIds.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Décalage circulaire déterminé par la graine : l'ordre relatif est conservé,
 * seul l'élément de départ change d'une visite à l'autre.
 */
export function rotateBySeed<T>(items: T[], seed: string): T[] {
  if (items.length < 2) return items;
  const start = parseInt(rank('rotate', seed).slice(0, 8), 16) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

/**
 * Règles d'engagement et de classement (fonctions pures, testées unitairement).
 * Inspirées du benchmark (reports/Benchmark applis de prédications.md) : on compte des
 * auditeurs uniques qualifiés plutôt que des lectures brutes, et seuls les partages
 * ouverts par quelqu'un d'autre comptent.
 */

/** Part de la durée à partir de laquelle une écoute est « qualifiée ». */
export const QUALIFIED_RATIO = 0.25;

/** Durée (secondes) à partir de laquelle une écoute est qualifiée, quelle que soit la longueur. */
export const QUALIFIED_MAX_SEC = 600;

/** Plancher (secondes) pour les messages très courts : 25 % d'un extrait de 40 s ne suffit pas. */
export const QUALIFIED_MIN_SEC = 30;

/**
 * Position (secondes) à atteindre pour qu'une écoute soit qualifiée :
 * 25 % de la durée, plafonnée à 10 min, avec un plancher de 30 s (ou toute la durée si plus courte).
 * Sans durée connue : 10 min.
 */
export function qualifyingThresholdSec(
  durationSec: number | null | undefined,
): number {
  if (!durationSec || durationSec <= 0) return QUALIFIED_MAX_SEC;
  const quarter = Math.ceil(durationSec * QUALIFIED_RATIO);
  const floor = Math.min(QUALIFIED_MIN_SEC, durationSec);
  return Math.min(QUALIFIED_MAX_SEC, Math.max(floor, quarter));
}

/** Écoute qualifiée : ≥ 25 % de la durée ou ≥ 10 min. */
export function isQualifiedListen(
  positionSec: number,
  durationSec: number | null | undefined,
): boolean {
  return positionSec >= qualifyingThresholdSec(durationSec);
}

// ── Classements ─────────────────────────────

export type RankingType = 'trending' | 'most_liked' | 'most_shared' | 'rising';
export const RANKING_TYPES: RankingType[] = [
  'trending',
  'most_liked',
  'most_shared',
  'rising',
];

/** Poids du score « tendances ». */
export const TRENDING_WEIGHTS = { listeners: 1, likes: 3, openedShares: 5 };

/** « En progression » : auditeurs qualifiés minimum sur la période courante. */
export const RISING_MIN_LISTENERS = 3;

/** « En progression » : lissage du dénominateur (évite qu'un passage de 0 à 1 auditeur domine). */
export const RISING_SMOOTHING = 3;

export type EngagementMetrics = {
  /** Auditeurs uniques qualifiés sur la période */
  listeners: number;
  /** « J'aime » reçus sur la période */
  likes: number;
  /** Partages ouverts par quelqu'un d'autre que leur auteur, sur la période */
  openedShares: number;
};

/**
 * Score « tendances » = auditeurs qualifiés + 3 × J'aime + 5 × partages ouverts.
 * Un partage ouvert vaut plus qu'une écoute : il amène un nouvel auditeur.
 */
export function trendingScore(m: EngagementMetrics): number {
  return (
    m.listeners * TRENDING_WEIGHTS.listeners +
    m.likes * TRENDING_WEIGHTS.likes +
    m.openedShares * TRENDING_WEIGHTS.openedShares
  );
}

/**
 * Score « en progression » = (auditeurs courants − auditeurs précédents) / (précédents + 3).
 * Vaut 0 sous le seuil de 3 auditeurs qualifiés ou sans croissance. Le lissage permet à une
 * petite église (0 → 5 auditeurs : 1,67) de dépasser une méga-église (100 → 150 : 0,49).
 */
export function risingScore(current: number, previous: number): number {
  if (current < RISING_MIN_LISTENERS || current <= previous) return 0;
  return (current - previous) / (previous + RISING_SMOOTHING);
}

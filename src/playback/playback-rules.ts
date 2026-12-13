/** Part de la durée à partir de laquelle un enseignement est considéré comme écouté en entier. */
export const FINISHED_RATIO = 0.95;

/** Secondes restantes en dessous desquelles un enseignement est considéré comme écouté en entier. */
export const FINISHED_TAIL_SEC = 5;

/**
 * Écoute terminée ? Vrai si la position atteint 95 % de la durée ou s'il reste moins de 5 s.
 * Sans durée connue, on ne peut pas conclure : non terminé.
 */
export function isFinished(
  positionSec: number,
  durationSec: number | null | undefined,
): boolean {
  if (!durationSec || durationSec <= 0) return false;
  return (
    positionSec >= durationSec * FINISHED_RATIO ||
    durationSec - positionSec < FINISHED_TAIL_SEC
  );
}

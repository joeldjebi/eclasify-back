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

/** Part de la durée réellement écoutée qui ouvre le droit de témoigner. */
export const TESTIMONY_LISTEN_RATIO = 0.8;

/** Une synchronisation est « en direct » si la date de l'appareil est à moins de 2 min de maintenant. */
export const LIVE_SYNC_WINDOW_MS = 120_000;

/** Vitesse de lecture maximale crédible (×2 plus une marge) : secondes de média par seconde réelle. */
export const LISTEN_MAX_RATE = 3;

/** Marge fixe (secondes) ajoutée au temps réel écoulé : gigue réseau, tampon de lecture. */
export const LISTEN_SLACK_SEC = 15;

/** Crédit maximal d'une toute première synchronisation en direct (l'app envoie dès le début de l'écoute). */
export const FIRST_LIVE_SYNC_CAP_SEC = 120;

export type ListenedInput = {
  /** Cumul déjà enregistré */
  previous: number;
  /** Cumul envoyé par le client (absent : ancien client) */
  sent?: number;
  /** Ancienne et nouvelle position (déduction pour les anciens clients) */
  positionBefore?: number | null;
  positionAfter: number;
  /** Heure serveur de la dernière synchronisation (null : première) */
  lastSyncAt?: Date | null;
  now: Date;
  /** Synchronisation en direct (date de l'appareil récente), sinon différée (hors ligne) */
  live: boolean;
  /** Durée du média connue du serveur ; sans elle, rien n'est crédité */
  durationSec?: number | null;
};

/**
 * Nouveau cumul de temps réellement écouté (secondes de média), jamais supérieur à la durée.
 *
 * - Client à jour (`sent`) : le cumul ne fait que croître ; en direct, sa croissance est bornée
 *   par le temps réel écoulé depuis la dernière synchronisation (×3 + 15 s), ce qui neutralise
 *   un envoi « tout écouté » d'un coup. Une synchronisation différée (hors ligne, `updatedAt`
 *   ancien) est acceptée jusqu'à la durée du média.
 * - Ancien client (sans `sent`) : on déduit l'écoute de l'avance de la position, seulement si
 *   elle est compatible avec le temps écoulé ; un saut (curseur déplacé) ne compte pas.
 */
export function nextListenedSec(i: ListenedInput): number {
  const duration = i.durationSec && i.durationSec > 0 ? i.durationSec : 0;
  if (!duration) return i.previous;
  const cap = (v: number) =>
    Math.max(i.previous, Math.min(Math.floor(v), duration));
  const elapsedSec = i.lastSyncAt
    ? Math.max(0, (i.now.getTime() - i.lastSyncAt.getTime()) / 1000)
    : null;
  const allowed =
    elapsedSec === null
      ? FIRST_LIVE_SYNC_CAP_SEC
      : elapsedSec * LISTEN_MAX_RATE + LISTEN_SLACK_SEC;

  if (i.sent !== undefined) {
    if (!i.live) return cap(i.sent);
    return cap(Math.min(i.sent, i.previous + allowed));
  }
  // Ancien client : seulement une avance régulière de la position
  if (!i.live || i.positionBefore == null) return i.previous;
  const delta = i.positionAfter - i.positionBefore;
  if (delta <= 0 || delta > allowed) return i.previous;
  return cap(i.previous + delta);
}

/** Part écoutée en pourcentage entier (0 à 100), 0 sans durée. */
export function listenedPercent(
  listenedSec: number,
  durationSec: number | null | undefined,
): number {
  if (!durationSec || durationSec <= 0) return 0;
  return Math.min(100, Math.floor((listenedSec / durationSec) * 100));
}

/** Seuil de 80 % atteint (comparaison exacte, sans arrondi). */
export function reachedTestimonyThreshold(
  listenedSec: number,
  durationSec: number | null | undefined,
): boolean {
  return (
    !!durationSec &&
    durationSec > 0 &&
    listenedSec >= durationSec * TESTIMONY_LISTEN_RATIO
  );
}

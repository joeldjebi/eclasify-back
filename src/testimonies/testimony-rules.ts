import { AppLanguage } from '../common/i18n/language';
import { ImpactReason } from '../generated/prisma/client';

/** Règles de « Ce message m'a aidé » et des témoignages (pures, testées unitairement). */

export const IMPACT_REASON_LABELS: Record<ImpactReason, string> = {
  CONSOLED: "M'a consolé",
  STRENGTHENED: "M'a fortifié",
  FREED: "M'a libéré",
  MOVED_FORWARD: "M'a fait avancer",
  ANSWERED: 'A répondu à ma question',
};

/** Libellés anglais des raisons (app en anglais). */
export const IMPACT_REASON_LABELS_EN: Record<ImpactReason, string> = {
  CONSOLED: 'It comforted me',
  STRENGTHENED: 'It strengthened me',
  FREED: 'It set me free',
  MOVED_FORWARD: 'It helped me move forward',
  ANSWERED: 'It answered my question',
};

/** Raisons de « Ce message m'a aidé », dans l'ordre, avec leur libellé dans la langue demandée. */
export function impactReasons(lang: AppLanguage = 'fr') {
  const labels = lang === 'en' ? IMPACT_REASON_LABELS_EN : IMPACT_REASON_LABELS;
  return (Object.keys(IMPACT_REASON_LABELS) as ImpactReason[]).map((code) => ({
    code,
    label: labels[code] || IMPACT_REASON_LABELS[code],
  }));
}

export const IMPACT_MAX_REASONS = 3;
export const TESTIMONY_MIN_LENGTH = 20;
export const TESTIMONY_MAX_LENGTH = 500;

/** Limites par fidèle (fenêtre glissante, en mémoire du processus). */
export const IMPACT_RATE_LIMIT = { max: 10, windowMs: 60_000 } as const;
export const TESTIMONY_RATE_LIMIT = { max: 5, windowMs: 3_600_000 } as const;

/** Signalements distincts en attente au-delà desquels un témoignage est masqué automatiquement. */
export const TESTIMONY_AUTO_HIDE_REPORTS = 3;
export const TESTIMONY_AUTO_HIDDEN_REASON =
  'Masqué automatiquement après plusieurs signalements (en attente de vérification).';

/** Témoignages « récents » proposés en vitrine et nombre maximal par église. */
export const FEATURED_WINDOW_DAYS = 180;
export const FEATURED_MAX_PER_ORGANIZATION = 2;
export const FEATURED_POOL_SIZE = 300;

export const ANONYMOUS_DISPLAY_NAME = 'Un fidèle';

/** Charte affichée au fidèle avant d'écrire un témoignage. */
export const TESTIMONY_CHARTER = [
  'Merci de partager ce que ce message a changé pour vous. Pour que chaque témoignage édifie :',
  '• Racontez votre expérience, sans promesse de guérison ni conseil médical (ne remplacez jamais un traitement).',
  "• Ne donnez aucune information personnelle sur d'autres personnes (nom, lieu, situation).",
  '• Restez respectueux envers chacun, y compris les autres églises.',
  '• Votre église relit chaque témoignage avant de le publier ; vous pouvez rester anonyme.',
].join('\n');

export const TESTIMONY_CHARTER_EN = [
  'Thank you for sharing what this message changed for you. So that every testimony builds others up:',
  '• Tell your own experience, without promising healing or giving medical advice (never replace a treatment).',
  '• Don’t share personal information about other people (name, place, situation).',
  '• Be respectful toward everyone, including other churches.',
  '• Your church reviews each testimony before publishing it; you can stay anonymous.',
].join('\n');

/** Charte dans la langue demandée (français par défaut). */
export function testimonyCharter(lang: AppLanguage = 'fr'): string {
  return lang === 'en' ? TESTIMONY_CHARTER_EN : TESTIMONY_CHARTER;
}

/** Nom public de l'auteur : prénom seul, « Un fidèle » si anonyme ou sans prénom. */
export function testimonyDisplayName(
  firstName: string | null | undefined,
  anonymous: boolean,
): string {
  if (anonymous) return ANONYMOUS_DISPLAY_NAME;
  const first = firstName?.trim().split(/\s+/)[0] ?? '';
  return first || ANONYMOUS_DISPLAY_NAME;
}

/**
 * Texte brut : retire les balises HTML et les caractères de contrôle, réduit les espaces
 * et les sauts de ligne en série, et retire les espaces de début et de fin.
 */
export function cleanTestimonyText(text: string): string {
  return (
    text
      .replace(/<[^>]*>/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/** Raisons sans doublon, dans l'ordre de l'énumération. */
export function normalizeReasons(reasons: ImpactReason[]): ImpactReason[] {
  const set = new Set(reasons);
  return Object.values(ImpactReason).filter((r) => set.has(r));
}

/** Compteurs par raison, toutes les raisons présentes (0 par défaut). */
export function emptyReasonCounts(): Record<ImpactReason, number> {
  return Object.fromEntries(
    Object.values(ImpactReason).map((r) => [r, 0]),
  ) as Record<ImpactReason, number>;
}

/** Garde au plus `max` éléments par clé, dans l'ordre reçu. */
export function capPerKey<T>(items: T[], key: (t: T) => string, max: number) {
  const seen = new Map<string, number>();
  return items.filter((item) => {
    const k = key(item);
    const n = seen.get(k) ?? 0;
    if (n >= max) return false;
    seen.set(k, n + 1);
    return true;
  });
}

/** Limiteur par clé en fenêtre glissante (en mémoire du processus). */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Vrai si une nouvelle action est permise maintenant (sans l'enregistrer). */
  allows(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length < this.max;
  }

  /** Enregistre une action. */
  record(key: string, now = Date.now()) {
    const list = this.recent(key, now);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.prune(now);
  }

  private recent(key: string, now: number) {
    return (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
  }

  private prune(now: number) {
    for (const [k, list] of this.hits) {
      if (list.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    }
  }
}

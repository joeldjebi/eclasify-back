import { PrayerStatus } from '../generated/prisma/client';

/** Règles des demandes de prière et du mur de prière (pures, testées unitairement). */

export const PRAYER_TEXT_MAX = 500;
export const PRAYER_TEXT_MIN = 3;
export const PRAYER_WALL_TEXT_MAX = 280;
export const PRAYER_NOTE_MAX = 1000;
/** Demandes par fidèle et par fenêtre glissante de 24 h (comptées en base). */
export const PRAYER_DAILY_LIMIT = 3;
export const PRAYER_DAILY_WINDOW_MS = 24 * 60 * 60_000;
/** Signalements distincts au-delà desquels une publication du mur est masquée. */
export const PRAYER_WALL_AUTO_HIDE_REPORTS = 3;
export const PRAYER_WALL_AUTO_HIDDEN_REASON =
  'Masquée automatiquement après plusieurs signalements (en attente de vérification).';
/** Conservation : PRAYED, ANSWERED et CLOSED sont supprimées 6 mois après la dernière activité. */
export const PRAYER_RETENTION_MONTHS = 6;
export const PRAYER_RETENTION_STATUSES: PrayerStatus[] = [
  PrayerStatus.PRAYED,
  PrayerStatus.ANSWERED,
  PrayerStatus.CLOSED,
];
export const PRAYER_CLEANUP_INTERVAL_MS = 24 * 60 * 60_000;

export const PRAYER_ANONYMOUS_NAME_FR = 'Un fidèle';
export const PRAYER_ANONYMOUS_NAME_EN = 'A believer';
export const PRAYER_WALL_ANONYMOUS_FR = 'Anonyme';
export const PRAYER_WALL_ANONYMOUS_EN = 'Anonymous';

/** Événements temps réel (namespace /realtime), jamais de contenu de prière dans la charge. */
export const PRAYER_EVENTS = {
  /** Aux membres autorisés de l'église : { requestId, organizationId, organizationName } */
  requestReceived: 'prayer.request.received',
  /** Au fidèle : { requestId, organizationId, organizationName } */
  requestPrayed: 'prayer.request.prayed',
  /** Aux responsables de l'église : { postId, organizationId, organizationName } */
  wallPending: 'prayer.wall.pending',
  /** À l'auteur d'une publication du mur : { postId, prayCount } */
  wallPrayed: 'prayer.wall.prayed',
} as const;

/** Date limite de conservation : au-delà, les demandes terminées sont supprimées. */
export function retentionCutoff(now = new Date()): Date {
  const d = new Date(now);
  d.setMonth(d.getMonth() - PRAYER_RETENTION_MONTHS);
  return d;
}

/** Texte brut : espaces superflus retirés, retours à la ligne conservés (3 consécutifs au plus). */
export function cleanPrayerText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Version publique par défaut : le texte, coupé proprement à 280 caractères. */
export function defaultWallText(text: string): string | null {
  return text.length <= PRAYER_WALL_TEXT_MAX ? text : null;
}

/** Mots et expressions qui évoquent le suicide ou l'automutilation (sans accents, minuscules). */
export const DISTRESS_TERMS_FR = [
  'suicide',
  'suicider',
  'me suicide',
  'me tuer',
  'en finir avec la vie',
  'en finir avec ma vie',
  'mettre fin a mes jours',
  'mettre fin a ma vie',
  'ne plus vivre',
  'ne veux plus vivre',
  'envie de mourir',
  'veux mourir',
  'voudrais mourir',
  'souhaite mourir',
  'plus envie de vivre',
  'disparaitre pour toujours',
  'me faire du mal',
  'me blesser',
  'me scarifier',
  'scarification',
  'automutilation',
  'me mutiler',
  'me couper les veines',
  'me pendre',
  'me jeter du pont',
  'avaler des cachets pour mourir',
];

export const DISTRESS_TERMS_EN = [
  'suicide',
  'suicidal',
  'kill myself',
  'killing myself',
  'end my life',
  'end it all',
  'take my own life',
  'take my life',
  'want to die',
  'wanna die',
  'wish i was dead',
  'wish i were dead',
  'no reason to live',
  'dont want to live',
  'do not want to live',
  'hurt myself',
  'harm myself',
  'self harm',
  'self-harm',
  'cut myself',
  'cutting myself',
  'hang myself',
  'overdose on purpose',
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’`´]/g, "'")
    .replace(/'/g, '')
    .replace(/\s+/g, ' ');
}

const DISTRESS_NORMALIZED = [...DISTRESS_TERMS_FR, ...DISTRESS_TERMS_EN].map(
  normalize,
);

/** Vrai si le texte évoque le suicide ou l'automutilation (le client affiche alors un message d'aide). */
export function detectDistress(text: string): boolean {
  const haystack = ` ${normalize(text)} `;
  return DISTRESS_NORMALIZED.some((term) => {
    // « me tuer » ne doit pas être trouvé dans « comme tuerie » : mots entiers
    const re = new RegExp(
      `(^|[^a-z])${term.replace(/[-]/g, '[- ]')}([^a-z]|$)`,
    );
    return re.test(haystack);
  });
}

export type HelpLine = { label: string; labelEn?: string; phone: string };

/** Numéros d'aide d'un pays tels que saisis par le Super Admin, nettoyés et traduits. */
export function presentHelpLines(
  raw: unknown,
  lang: 'fr' | 'en',
): { label: string; phone: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const l = item as Partial<HelpLine> | null;
    if (!l || typeof l.phone !== 'string' || typeof l.label !== 'string')
      return [];
    const label = lang === 'en' && l.labelEn ? l.labelEn : l.label;
    return [{ label, phone: l.phone }];
  });
}

export const prayerDisplayName = (
  firstName: string | null | undefined,
  anonymous: boolean,
  lang: 'fr' | 'en' = 'fr',
) =>
  anonymous || !firstName?.trim()
    ? lang === 'en'
      ? PRAYER_ANONYMOUS_NAME_EN
      : PRAYER_ANONYMOUS_NAME_FR
    : firstName.trim();

export const wallDisplayName = (
  firstName: string | null | undefined,
  anonymous: boolean,
  lang: 'fr' | 'en' = 'fr',
) =>
  anonymous || !firstName?.trim()
    ? lang === 'en'
      ? PRAYER_WALL_ANONYMOUS_EN
      : PRAYER_WALL_ANONYMOUS_FR
    : firstName.trim();

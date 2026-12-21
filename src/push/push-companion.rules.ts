/**
 * Règles des notifications d'accompagnement (sans base de données, testées à part).
 *
 * Deux moteurs se partagent les jours : le serveur envoie les jours **impairs** (comptés depuis le
 * 1er janvier 1970, date locale du fidèle) et l'app mobile programme les siennes les jours **pairs**
 * (même calcul dans `lib/core/push/companion_rules.dart`). Ainsi un fidèle reçoit au plus une
 * notification d'accompagnement par jour, sans que l'app et le serveur aient à se parler.
 */

/** Types envoyés par le serveur (l'app gère « reprendre » et « pour ce que vous vivez »). */
export const COMPANION_TYPES = ['popular', 'testimony'] as const;
export type CompanionType = (typeof COMPANION_TYPES)[number];

/** Plages d'envoi (minutes depuis minuit, heure locale) : matin, midi, fin d'après-midi. */
export const COMPANION_SLOTS: readonly [number, number][] = [
  [7 * 60, 9 * 60],
  [12 * 60, 14 * 60],
  [18 * 60, 20 * 60],
];

export const DEFAULT_TIMEZONE = 'Africa/Abidjan';

/** Date locale (AAAA-MM-JJ) et minute du jour dans le fuseau [timeZone]. */
export function localClock(
  now: Date,
  timeZone: string,
): { date: string; minute: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  } catch {
    // Fuseau inconnu : celui par défaut (Côte d'Ivoire, GMT)
    return localClock(now, DEFAULT_TIMEZONE);
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minute: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** Numéro du jour (jours depuis le 1er janvier 1970) d'une date locale AAAA-MM-JJ. */
export function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Jour du serveur : impair. Les jours pairs sont ceux de l'app. */
export const isServerDay = (date: string) => dayNumber(date) % 2 === 1;

/** Empreinte FNV-1a 32 bits (même calcul que l'app : ordre stable sans base). */
export function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Minute d'envoi prévue pour ce fidèle ce jour-là : une plage et une minute tirées au hasard, mais
 * toujours les mêmes pour le même fidèle et le même jour (plusieurs passes, plusieurs serveurs).
 */
export function plannedMinute(userId: string, date: string): number {
  const h = fnv(`${userId}:${date}`);
  const [start, end] = COMPANION_SLOTS[h % COMPANION_SLOTS.length];
  return start + (Math.floor(h / COMPANION_SLOTS.length) % (end - start));
}

/** Fin de la plage qui contient [minute] (au-delà, l'envoi du jour est abandonné). */
export function slotEnd(minute: number): number {
  return (
    COMPANION_SLOTS.find(([s, e]) => minute >= s && minute < e)?.[1] ?? minute
  );
}

/** C'est le moment d'envoyer : jour du serveur, minute prévue passée, plage pas encore finie. */
export function isDue(userId: string, now: Date, timeZone: string): boolean {
  const { date, minute } = localClock(now, timeZone);
  if (!isServerDay(date)) return false;
  const planned = plannedMinute(userId, date);
  return minute >= planned && minute < slotEnd(planned);
}

/** Ouvertures et envois passés d'un type, pour un fidèle. */
export interface TypeStats {
  sent: number;
  opened: number;
}

/**
 * Poids d'un type : taux d'ouverture lissé (1 ouverture sur 2 envois au départ). Un type que le
 * fidèle n'ouvre jamais devient rare, sans disparaître tout à fait.
 */
export const typeWeight = (s: TypeStats | undefined) =>
  ((s?.opened ?? 0) + 1) / ((s?.sent ?? 0) + 2);

/** Tirage pondéré d'un candidat ; [rand] entre 0 et 1 (exclu). */
export function pickWeighted<T extends { type: CompanionType }>(
  candidates: T[],
  stats: Partial<Record<CompanionType, TypeStats>>,
  rand: number,
): T | null {
  if (candidates.length === 0) return null;
  const weights = candidates.map((c) => typeWeight(stats[c.type]));
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rand * total;
  for (let i = 0; i < candidates.length; i++) {
    x -= weights[i];
    if (x < 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

/** Nombre pseudo-aléatoire stable entre 0 et 1 pour ce fidèle et ce jour. */
export const dailyRandom = (userId: string, date: string) =>
  fnv(`pick:${userId}:${date}`) / 0x1_0000_0000;

/** Contenu proposé à un fidèle. */
export interface CompanionCandidate {
  type: CompanionType;
  teachingId: string;
  title: string;
  /** Église ou chaîne du serviteur (populaire) */
  church?: string;
  /** Nombre de témoignages publiés cette semaine (témoignage) */
  count?: number;
}

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** Textes FR et EN d'une notification d'accompagnement. Jamais de contenu personnel. */
export function companionTexts(c: CompanionCandidate): {
  title: string;
  body: string;
  titleEn: string;
  bodyEn: string;
} {
  const title = cut(c.title, 120);
  if (c.type === 'popular') {
    const church = cut(c.church ?? '', 60);
    return {
      title: cut(`Le plus écouté cette semaine à ${church}`, 100),
      body: `« ${title} »`,
      titleEn: cut(`Most listened this week at ${church}`, 100),
      bodyEn: `“${title}”`,
    };
  }
  const n = c.count ?? 1;
  return {
    title: 'Ce message a touché des vies',
    body:
      n > 1
        ? `${n} nouveaux témoignages sur « ${title} », que vous avez écouté.`
        : `Un nouveau témoignage sur « ${title} », que vous avez écouté.`,
    titleEn: 'This message touched lives',
    bodyEn:
      n > 1
        ? `${n} new testimonies on “${title}”, which you listened to.`
        : `A new testimony on “${title}”, which you listened to.`,
  };
}

/** Lien d'ouverture : la page du message (les témoignages y sont affichés). */
export const companionRoute = (c: CompanionCandidate) =>
  `eclesify://app/t/${c.teachingId}`;

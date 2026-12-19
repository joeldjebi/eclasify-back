/**
 * Filtres de la publication automatique (témoignages d'exaucement, mur de prière sans église) :
 * un texte qui en déclenche un attend la validation du Super Admin au lieu d'être publié.
 * Fonctions pures, testées unitairement.
 */

export type AutoModerationFlag = 'link' | 'email' | 'phone' | 'word';

const LINK =
  /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\.(?:com|net|org|ci|fr|info|biz|io|me|co|online|site|xyz)\b/i;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const HANDLE = /(?:^|\s)@[a-z0-9_.]{3,}/i;
/** 8 chiffres ou plus, éventuellement séparés (espaces, points, tirets) : numéro de téléphone */
const PHONE = /(?:\+|00)?\d(?:[\s.\-()]*\d){7,}/;

/**
 * Mots blessants ou d'appel à l'argent (français et anglais), comparés sans accents ni casse,
 * en mot entier. Liste volontairement courte : les signalements des fidèles prennent le relais.
 */
const BLOCKED_WORDS = [
  'connard',
  'connasse',
  'salope',
  'salaud',
  'pute',
  'putain',
  'encule',
  'enculer',
  'batard',
  'pd',
  'nique',
  'niquer',
  'fdp',
  'merde',
  'abruti',
  'idiot',
  'imbecile',
  'cretin',
  'debile',
  'sorcier',
  'sorciere',
  'marabout',
  'feticheur',
  'whatsapp',
  'telegram',
  'arnaque',
  'escroc',
  'escroquerie',
  'fuck',
  'shit',
  'bitch',
  'bastard',
  'asshole',
  'scam',
];

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Motifs qui empêchent la publication automatique ; vide = publiable tout de suite. */
export function autoModerationFlags(text: string): AutoModerationFlag[] {
  const flags: AutoModerationFlag[] = [];
  if (LINK.test(text) || HANDLE.test(text)) flags.push('link');
  if (EMAIL.test(text)) flags.push('email');
  if (PHONE.test(text)) flags.push('phone');
  const words = new Set(
    normalize(text)
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
  if (BLOCKED_WORDS.some((w) => words.has(w))) flags.push('word');
  return flags;
}

/** Publication automatique possible : réglage du pays actif et aucun filtre déclenché. */
export function canAutoPublish(
  enabled: boolean | null | undefined,
  ...texts: (string | null | undefined)[]
): boolean {
  if (enabled === false) return false;
  return texts.every((t) => !t || autoModerationFlags(t).length === 0);
}

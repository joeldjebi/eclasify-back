import { Cue, groupSentences } from '../subtitles/subtitle-rules';
import { DubLanguage } from './dubbing-rules';

/** Voix proposée à l'église : générique (homme ou femme), jamais une voix clonée. */
export type AiVoice = 'male' | 'female';
export const AI_VOICES: readonly AiVoice[] = ['male', 'female'];
export const isAiVoice = (v: unknown): v is AiVoice =>
  v === 'male' || v === 'female';

/** Source d'une piste : fournie par l'église ou fabriquée par la voix de synthèse. */
export const DUB_SOURCE_HUMAN = 'HUMAN';
export const DUB_SOURCE_AI = 'AI';

export interface VoiceSpec {
  /** Langue de prononciation de Kokoro */
  lang: string;
  /** Voix Kokoro et poids (mélange pondéré) */
  voices: [string, number][];
  /** Débit (1 = normal) */
  speed: number;
}

/**
 * Voix Kokoro v1.0 choisies par l'utilisateur à l'écoute (2026-12-21). Kokoro n'a pas de voix d'homme
 * française : celle-ci mélange la voix française (siwis) et une voix d'homme (michael).
 */
export const VOICE_SPECS: Record<DubLanguage, Record<AiVoice, VoiceSpec>> = {
  fr: {
    male: {
      lang: 'fr-fr',
      voices: [
        ['ff_siwis', 0.5],
        ['am_michael', 0.5],
      ],
      speed: 0.95,
    },
    female: { lang: 'fr-fr', voices: [['ff_siwis', 1]], speed: 0.95 },
  },
  en: {
    male: { lang: 'en-gb', voices: [['bm_george', 1]], speed: 0.95 },
    female: { lang: 'en-us', voices: [['af_bella', 1]], speed: 0.95 },
  },
};

/** Phrase à lire, à partir de son premier sous-titre. */
export interface SpokenSentence {
  start: number;
  end: number;
  text: string;
}

/** Un texte qui se prononce : au moins une lettre ou un chiffre (« » », « … » seuls ne se lisent pas). */
export const isSpeakable = (text: string) => /[\p{L}\p{N}]/u.test(text);

/**
 * Sous-titres traduits → phrases entières (une voix lit mal des morceaux de 84 caractères :
 * intonation coupée au milieu des phrases). Textes vides ou sans aucun mot écartés.
 */
export function sentencesFromCues(cues: Cue[]): SpokenSentence[] {
  const sorted = [...cues]
    .filter((c) => isSpeakable(c.text) && c.end > c.start)
    .sort((a, b) => a.start - b.start);
  return groupSentences(sorted)
    .map((g) => ({
      start: sorted[g[0]].start,
      end: sorted[g[g.length - 1]].end,
      text: g
        .map((i) => sorted[i].text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((s) => isSpeakable(s.text));
}

/** Accélération maximale d'une phrase trop longue pour sa place (au-delà, la voix devient pressée). */
export const MAX_TEMPO = 1.25;
/** Silence minimal entre deux phrases lues. */
export const MIN_GAP_SEC = 0.12;

export interface PlacedClip {
  /** Début de la phrase lue, en secondes depuis le début du message */
  at: number;
  /** Accélération appliquée (1 = aucune) */
  tempo: number;
  /** Durée après accélération */
  seconds: number;
}

/**
 * Place chaque phrase lue sur le temps du message : elle commence quand l'orateur la dit (début de
 * son sous-titre), ou juste après la phrase précédente si celle-ci déborde. Une phrase plus longue
 * que sa place (jusqu'à la phrase suivante) est accélérée, au plus de MAX_TEMPO ; le retard restant
 * se rattrape aux silences suivants. Jamais deux phrases l'une sur l'autre.
 */
export function placeClips(
  sentences: { start: number; seconds: number }[],
  totalSec: number,
): PlacedClip[] {
  const placed: PlacedClip[] = [];
  let free = 0; // première seconde libre
  sentences.forEach((s, i) => {
    const at = Math.max(s.start, free);
    const nextStart = sentences[i + 1]?.start ?? totalSec;
    const room = nextStart - at - MIN_GAP_SEC;
    const tempo =
      s.seconds <= 0
        ? 1
        : room <= 0
          ? MAX_TEMPO
          : Math.min(MAX_TEMPO, Math.max(1, s.seconds / room));
    const rounded = Math.round(tempo * 100) / 100;
    const seconds = s.seconds / rounded;
    placed.push({ at, tempo: rounded, seconds });
    free = at + seconds + MIN_GAP_SEC;
  });
  return placed;
}

/** Part de phrases accélérées ou décalées : sert à prévenir l'église si la voix est souvent pressée. */
export function timingReport(
  sentences: { start: number }[],
  placed: PlacedClip[],
) {
  const n = placed.length || 1;
  const fast = placed.filter((p) => p.tempo > 1).length;
  const late = placed.filter((p, i) => p.at - sentences[i].start > 2).length;
  return { fastShare: fast / n, lateShare: late / n };
}

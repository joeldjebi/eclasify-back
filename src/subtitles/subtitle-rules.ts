/** Règles pures des sous-titres : pistes, parsing de whisper, VTT, lots de traduction, validation. */

export type SubtitleLanguage = 'fr' | 'en';
export const SUBTITLE_LANGUAGES: SubtitleLanguage[] = ['fr', 'en'];
export const SUBTITLE_LABELS: Record<SubtitleLanguage, string> = {
  fr: 'Français',
  en: 'English',
};

export const MAX_CUES = 5000;
export const MAX_CUE_TEXT = 200;
/** Écart toléré entre la fin d'un sous-titre et la durée annoncée du média (arrondis de ffprobe). */
export const DURATION_SLACK_SEC = 2;

/** Un sous-titre : secondes (décimales), texte d'une ou deux lignes. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

export const isSubtitleLanguage = (v: string): v is SubtitleLanguage =>
  (SUBTITLE_LANGUAGES as string[]).includes(v);

/** L'autre langue (fr ↔ en). */
export const otherLanguage = (l: SubtitleLanguage): SubtitleLanguage =>
  l === 'fr' ? 'en' : 'fr';

/** Langue d'un enseignement (« fr », « en », « fr-CI »…) → langue de sous-titres, ou null. */
export function spokenLanguage(language: string | null | undefined) {
  const base = (language ?? '').toLowerCase().slice(0, 2);
  return isSubtitleLanguage(base) ? base : null;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Coupe un texte trop long sur les espaces, par morceaux de `max` caractères au plus. */
export function splitText(text: string, max = MAX_CUE_TEXT): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  let current = '';
  for (let word of words) {
    while (word.length > max) {
      if (current) parts.push(current);
      parts.push(word.slice(0, max));
      word = word.slice(max);
      current = '';
    }
    if (current && current.length + 1 + word.length > max) {
      parts.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Marqueurs non parlés de whisper : [BLANK_AUDIO], (musique), ♪… */
const NON_SPEECH = /^[[(♪*].*[\])♪*]$/;

/**
 * Phrases que whisper invente sur la musique ou le silence (apprises de vieux sous-titres de
 * télévision et de vidéos en ligne) : jamais dites dans une prédication, écartées.
 */
export const HALLUCINATIONS: RegExp[] = [
  /sous-?titr\w*.{0,40}(radio-canada|amara|st['’]? ?50\d|communaut)/i,
  /^sous-?titr\w* (par|réalisés?)\b/i,
  /merci d['’]avoir regardé/i,
  /n['’]oubliez pas de vous abonner|abonnez-vous( à (la|ma|notre) chaîne)?[\s.!]*$/i,
  /amara\.org/i,
  /^(thanks|thank you) (so much )?for watching/i,
  /^subtitles? (by|from)\b/i,
  /^please subscribe/i,
];

export const isHallucination = (text: string) =>
  HALLUCINATIONS.some((re) => re.test(text.trim()));

/** Sous-titre lisible : au plus 84 caractères (deux lignes courtes à l'écran). */
export const READABLE_CHARS = 84;

/**
 * Découpe un texte en sous-titres lisibles : au plus [max] caractères, de préférence juste après une
 * ponctuation (fin de phrase, puis virgule) quand le morceau est déjà assez long.
 */
export function splitReadable(text: string, max = READABLE_CHARS): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  let current: string[] = [];
  let length = 0;
  const flush = () => {
    if (current.length) parts.push(current.join(' '));
    current = [];
    length = 0;
  };
  for (const word of words) {
    if (word.length > max) {
      flush();
      parts.push(...splitText(word, max));
      continue;
    }
    if (length && length + 1 + word.length > max) flush();
    current.push(word);
    length += (length ? 1 : 0) + word.length;
    // Coupure naturelle : fin de phrase dès la moitié, virgule aux trois quarts
    if (
      (/[.!?…]["»”)]?$/.test(word) && length >= max * 0.5) ||
      (/[,;:]$/.test(word) && length >= max * 0.75)
    ) {
      flush();
    }
  }
  flush();
  return parts;
}

/**
 * Sortie JSON de whisper-cli (`-oj`) → sous-titres. Temps en millisecondes (`offsets`), segments
 * vides ou non parlés écartés, textes trop longs coupés (durée répartie au prorata des caractères).
 */
export function parseWhisperJson(raw: string, durationSec?: number): Cue[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Sortie de la transcription illisible.');
  }
  const segments = (data as { transcription?: unknown })?.transcription;
  if (!Array.isArray(segments)) {
    throw new Error('Sortie de la transcription inattendue.');
  }
  const cues: Cue[] = [];
  for (const segment of segments as Array<{
    offsets?: { from?: number; to?: number };
    text?: string;
  }>) {
    const from = Number(segment.offsets?.from);
    const to = Number(segment.offsets?.to);
    const text = (segment.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text || NON_SPEECH.test(text) || isHallucination(text)) continue;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0) continue;
    let start = from / 1000;
    let end = Math.max(to / 1000, start + 0.5);
    if (durationSec) {
      if (start >= durationSec) continue;
      end = Math.min(end, durationSec);
      if (end <= start) continue;
    }
    // Pas de chevauchement avec le précédent
    const previous = cues[cues.length - 1];
    if (previous && start < previous.end) {
      start = previous.end;
      if (end <= start) end = start + 0.5;
    }
    const parts = splitReadable(text);
    const total = parts.reduce((n, p) => n + p.length, 0);
    let cursor = start;
    parts.forEach((part, index) => {
      const share =
        index === parts.length - 1
          ? end
          : cursor + ((end - start) * part.length) / total;
      cues.push({ start: round3(cursor), end: round3(share), text: part });
      cursor = share;
    });
  }
  return cues;
}

/** 83.5 → « 00:01:23.500 » */
export function vttTime(sec: number): string {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/** Fichier WebVTT d'une piste. */
export function toVtt(cues: Cue[]): string {
  const body = cues
    .map(
      (c, i) =>
        // « --> » dans le texte fermerait la ligne de temps : neutralisé
        `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text
          .replace(/-->/g, '->')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')}\n`,
    )
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

export interface TranslationBatch {
  /** Sous-titres à traduire (indices globaux) */
  items: Array<{ i: number; text: string }>;
  before: string[];
  after: string[];
}

/** Lots d'environ `size` sous-titres, avec `context` voisins de chaque côté (non traduits). */
export function makeBatches(
  texts: string[],
  size = 100,
  context = 4,
): TranslationBatch[] {
  const batches: TranslationBatch[] = [];
  for (let from = 0; from < texts.length; from += size) {
    const to = Math.min(from + size, texts.length);
    batches.push({
      items: texts.slice(from, to).map((text, k) => ({ i: from + k, text })),
      before: texts.slice(Math.max(0, from - context), from),
      after: texts.slice(to, to + context),
    });
  }
  return batches;
}

/** Réponse du traducteur : mêmes indices, même nombre, textes non vides ; sinon une erreur. */
export function checkTranslation(
  batch: TranslationBatch,
  out: unknown,
): string[] {
  if (!Array.isArray(out) || out.length !== batch.items.length) {
    throw new Error(
      'La traduction ne compte pas autant de lignes que la source.',
    );
  }
  return batch.items.map((item, k) => {
    const row = out[k] as { i?: unknown; text?: unknown } | undefined;
    if (!row || row.i !== item.i || typeof row.text !== 'string') {
      throw new Error('Les indices de la traduction ne correspondent pas.');
    }
    const text = row.text.replace(/\s+/g, ' ').trim();
    if (!text) throw new Error('Une ligne traduite est vide.');
    return text;
  });
}

/** Traductions → sous-titres de même durée ; un texte trop long est raccourci proprement. */
export function applyTranslation(cues: Cue[], texts: string[]): Cue[] {
  return cues.flatMap((cue, i) => {
    const parts = splitReadable(texts[i]);
    const total = parts.reduce((n, p) => n + p.length, 0) || 1;
    let cursor = cue.start;
    return parts.map((text, index) => {
      const end =
        index === parts.length - 1
          ? cue.end
          : cursor + ((cue.end - cue.start) * text.length) / total;
      const out = { start: round3(cursor), end: round3(end), text };
      cursor = end;
      return out;
    });
  });
}

// ── Traduction locale (Argos Translate) : phrases entières, puis répartition sur les temps ──

/** Une phrase ne regroupe pas plus de sous-titres, ni plus de caractères (le traducteur coupe au-delà). */
export const SENTENCE_MAX_CUES = 6;
export const SENTENCE_MAX_CHARS = 450;

const SENTENCE_END = /[.!?…:;»"”)]\s*$/;

/**
 * Regroupe les sous-titres en phrases (fin par une ponctuation forte, ou limites atteintes) : un
 * traducteur phrase par phrase traduit bien mieux une phrase entière que ses morceaux.
 * Renvoie les indices de chaque groupe, dans l'ordre.
 */
export function groupSentences(cues: Cue[]): number[][] {
  const groups: number[][] = [];
  let current: number[] = [];
  let chars = 0;
  cues.forEach((cue, i) => {
    current.push(i);
    chars += cue.text.length + 1;
    const next = cues[i + 1];
    const long =
      current.length >= SENTENCE_MAX_CUES ||
      (next !== undefined && chars + next.text.length > SENTENCE_MAX_CHARS);
    if (!next || SENTENCE_END.test(cue.text) || long) {
      groups.push(current);
      current = [];
      chars = 0;
    }
  });
  return groups;
}

/**
 * Traduction d'une phrase → sous-titres sur les temps de ses morceaux d'origine. Les mots traduits sont
 * répartis selon la longueur des morceaux source ; s'il y a moins de mots que de morceaux, des
 * morceaux voisins sont réunis (jamais de sous-titre vide).
 */
export function distributeSentence(group: Cue[], translated: string): Cue[] {
  const words = translated.split(/\s+/).filter(Boolean);
  if (words.length === 0 || group.length === 0) return [];
  const parts = Math.min(group.length, words.length);
  // Morceaux source réunis en [parts] blocs consécutifs
  const blocks: Cue[][] = [];
  for (let j = 0; j < parts; j++) {
    const from = Math.floor((j * group.length) / parts);
    const to = Math.floor(((j + 1) * group.length) / parts);
    blocks.push(group.slice(from, to));
  }
  const weights = blocks.map((b) =>
    Math.max(
      1,
      b.reduce((n, c) => n + c.text.length, 0),
    ),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  const out: Cue[] = [];
  let used = 0;
  let acc = 0;
  blocks.forEach((block, j) => {
    acc += weights[j];
    const left = parts - j - 1;
    // Au moins un mot par bloc, et assez de mots pour les blocs suivants
    let until =
      j === parts - 1 ? words.length : Math.round((acc / total) * words.length);
    until = Math.max(used + 1, Math.min(until, words.length - left));
    const text = words.slice(used, until).join(' ');
    used = until;
    out.push(
      ...applyTranslation(
        [{ start: block[0].start, end: block[block.length - 1].end, text }],
        [text],
      ),
    );
  });
  return out;
}

/** Validation d'une liste de sous-titres envoyée par l'église ; renvoie la liste nettoyée. */
export function validateCues(
  input: Cue[],
  durationSec: number | null,
): { cues: Cue[] } | { error: string } {
  if (input.length === 0) return { error: 'Ajoutez au moins un sous-titre.' };
  if (input.length > MAX_CUES) {
    return { error: `Pas plus de ${MAX_CUES} sous-titres.` };
  }
  const cues: Cue[] = [];
  let previousEnd = 0;
  for (const [index, cue] of input.entries()) {
    const n = index + 1;
    if (!(cue.end > cue.start)) {
      return { error: `Sous-titre ${n} : la fin doit suivre le début.` };
    }
    if (cue.start < previousEnd - 0.0005) {
      return { error: `Sous-titre ${n} : les temps doivent être croissants.` };
    }
    if (durationSec && cue.end > durationSec + DURATION_SLACK_SEC) {
      return { error: `Sous-titre ${n} : dépasse la durée du message.` };
    }
    const text = cue.text.replace(/[ \t]+/g, ' ').trim();
    if (text.length < 1 || text.length > MAX_CUE_TEXT) {
      return {
        error: `Sous-titre ${n} : le texte doit faire de 1 à ${MAX_CUE_TEXT} caractères.`,
      };
    }
    previousEnd = cue.end;
    cues.push({ start: round3(cue.start), end: round3(cue.end), text });
  }
  return { cues };
}

/** Pistes publiées d'un message, telles que l'app, le site et la console les reçoivent. */
export function presentSubtitles(
  teachingId: string,
  tracks:
    | Array<{ language: string; source: string; translated: boolean }>
    | null
    | undefined,
) {
  return (tracks ?? []).flatMap((t) =>
    isSubtitleLanguage(t.language)
      ? [
          {
            language: t.language,
            label: SUBTITLE_LABELS[t.language],
            /** Non relue par l'église */
            auto: t.source !== 'EDITED',
            translated: t.translated,
            url: `/api/v1/teachings/${teachingId}/subtitles/${t.language}.vtt`,
          },
        ]
      : [],
  );
}

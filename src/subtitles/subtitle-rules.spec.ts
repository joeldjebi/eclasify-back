import {
  applyTranslation,
  checkTranslation,
  makeBatches,
  parseWhisperJson,
  isHallucination,
  splitReadable,
  READABLE_CHARS,
  presentSubtitles,
  splitText,
  spokenLanguage,
  toVtt,
  validateCues,
  vttTime,
} from './subtitle-rules';

const whisper = (segments: Array<[number, number, string]>) =>
  JSON.stringify({
    transcription: segments.map(([from, to, text]) => ({
      timestamps: { from: '00:00:00,000', to: '00:00:01,000' },
      offsets: { from, to },
      text,
    })),
  });

describe('Sous-titres : règles', () => {
  describe('inventions de whisper et lisibilité (cas vus en production)', () => {
    it('écarte les phrases inventées sur la musique ou le silence', () => {
      for (const t of [
        'Sous-titrage Société Radio-Canada',
        "Sous-titrage ST' 501",
        "Sous-titres réalisés par la communauté d'Amara.org",
        "Merci d'avoir regardé cette vidéo !",
        'Abonnez-vous à la chaîne !',
        'Thank you for watching.',
        'Subtitles by the Amara.org community',
        'Merci d’avoir regardé',
      ]) {
        expect(isHallucination(t)).toBe(true);
      }
      for (const t of [
        'Le Saint-Esprit veut faire une œuvre nouvelle.',
        'Merci Seigneur pour ta grâce.',
        'Regardez ce que dit Jean au chapitre 3.',
      ]) {
        expect(isHallucination(t)).toBe(false);
      }
      const cues = parseWhisperJson(
        whisper([
          [0, 12650, ' Sous-titrage Société Radio-Canada'],
          [12650, 15000, ' Amen.'],
        ]),
      );
      expect(cues).toEqual([{ start: 12.65, end: 15, text: 'Amen.' }]);
    });

    it('coupe un long segment en sous-titres lisibles, aux ponctuations', () => {
      const text =
        "Tenez, mon ami, toi je ne te connais pas, toi maintenant je te connais pas, c'est la fête, c'est le maman, c'est le voisin d'un côté là, je vais te soutenir, le voisin de derrière là.";
      const parts = splitReadable(text);
      expect(parts.length).toBeGreaterThanOrEqual(3);
      expect(parts.every((p) => p.length <= READABLE_CHARS)).toBe(true);
      expect(parts.join(' ')).toBe(text);
      // Coupé après une virgule, pas au milieu d'un groupe de mots
      expect(parts.slice(0, -1).every((p) => /[,.!?;:]$/.test(p))).toBe(true);

      const cues = parseWhisperJson(whisper([[0, 25940, ` ${text}`]]));
      expect(cues.length).toBe(parts.length);
      expect(cues[0].start).toBe(0);
      expect(cues.at(-1)!.end).toBe(25.94);
      expect(cues.every((c) => c.end - c.start < 12)).toBe(true);
    });
  });

  describe('parseWhisperJson', () => {
    it('convertit les millisecondes, nettoie le texte et écarte les segments vides ou non parlés', () => {
      const cues = parseWhisperJson(
        whisper([
          [0, 2500, ' Bonjour   à tous. '],
          [2500, 3000, ' [BLANK_AUDIO]'],
          [3000, 3500, '   '],
          [3500, 6000, ' Que Dieu vous bénisse.'],
        ]),
      );
      expect(cues).toEqual([
        { start: 0, end: 2.5, text: 'Bonjour à tous.' },
        { start: 3.5, end: 6, text: 'Que Dieu vous bénisse.' },
      ]);
    });

    it('évite les chevauchements, borne à la durée et coupe les textes trop longs', () => {
      const long = Array.from({ length: 60 }, () => 'parole').join(' ');
      const cues = parseWhisperJson(
        whisper([
          [0, 4000, 'Un'],
          [3000, 5000, 'Deux'],
          [6000, 20000, long],
          [30000, 31000, 'Hors durée'],
        ]),
        10,
      );
      expect(cues[1].start).toBe(4);
      expect(cues.every((c) => c.text.length <= 200)).toBe(true);
      expect(cues.length).toBeGreaterThan(3);
      expect(cues.at(-1)!.end).toBe(10);
      expect(cues.some((c) => c.text === 'Hors durée')).toBe(false);
      for (let i = 1; i < cues.length; i++) {
        expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].end - 1e-9);
      }
    });

    it('refuse une sortie illisible', () => {
      expect(() => parseWhisperJson('pas du json')).toThrow();
      expect(() => parseWhisperJson('{"a":1}')).toThrow();
    });
  });

  describe('WebVTT', () => {
    it('formate les temps', () => {
      expect(vttTime(0)).toBe('00:00:00.000');
      expect(vttTime(83.5)).toBe('00:01:23.500');
      expect(vttTime(3723.0004)).toBe('01:02:03.000');
    });

    it('génère le fichier et neutralise les caractères réservés', () => {
      const vtt = toVtt([
        { start: 1, end: 2.5, text: 'A --> B & <i>C</i>' },
        { start: 3, end: 4, text: 'Fin' },
      ]);
      expect(vtt).toBe(
        'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nA -> B &amp; &lt;i>C&lt;/i>\n\n2\n00:00:03.000 --> 00:00:04.000\nFin\n',
      );
    });
  });

  describe('lots de traduction', () => {
    const texts = Array.from({ length: 250 }, (_, i) => `ligne ${i}`);

    it('découpe en lots de 100 avec les voisins en contexte', () => {
      const batches = makeBatches(texts);
      expect(batches.map((b) => b.items.length)).toEqual([100, 100, 50]);
      expect(batches[1].items[0]).toEqual({ i: 100, text: 'ligne 100' });
      expect(batches[0].before).toEqual([]);
      expect(batches[0].after).toEqual([
        'ligne 100',
        'ligne 101',
        'ligne 102',
        'ligne 103',
      ]);
      expect(batches[1].before.at(-1)).toBe('ligne 99');
      expect(batches[2].after).toEqual([]);
    });

    it('vérifie strictement nombre et indices', () => {
      const [batch] = makeBatches(['a', 'b']);
      expect(
        checkTranslation(batch, [
          { i: 0, text: ' A ' },
          { i: 1, text: 'B' },
        ]),
      ).toEqual(['A', 'B']);
      expect(() => checkTranslation(batch, [{ i: 0, text: 'A' }])).toThrow();
      expect(() =>
        checkTranslation(batch, [
          { i: 1, text: 'B' },
          { i: 0, text: 'A' },
        ]),
      ).toThrow();
      expect(() =>
        checkTranslation(batch, [
          { i: 0, text: 'A' },
          { i: 1, text: '  ' },
        ]),
      ).toThrow();
      expect(() => checkTranslation(batch, null)).toThrow();
    });

    it('garde les temps de la source', () => {
      const out = applyTranslation(
        [
          { start: 0, end: 2, text: 'a' },
          { start: 2, end: 4, text: 'b' },
        ],
        ['A', 'B'],
      );
      expect(out).toEqual([
        { start: 0, end: 2, text: 'A' },
        { start: 2, end: 4, text: 'B' },
      ]);
    });
  });

  describe('validateCues', () => {
    const ok = [
      { start: 0, end: 2, text: 'Un' },
      { start: 2, end: 4, text: ' Deux ' },
    ];

    it('accepte et nettoie', () => {
      expect(validateCues(ok, 10)).toEqual({
        cues: [
          { start: 0, end: 2, text: 'Un' },
          { start: 2, end: 4, text: 'Deux' },
        ],
      });
    });

    it.each([
      ['vide', [], 10],
      ['fin avant début', [{ start: 2, end: 2, text: 'x' }], 10],
      [
        'temps décroissants',
        [
          { start: 5, end: 6, text: 'x' },
          { start: 4, end: 7, text: 'y' },
        ],
        10,
      ],
      ['hors durée', [{ start: 9, end: 20, text: 'x' }], 10],
      ['texte vide', [{ start: 0, end: 1, text: '   ' }], 10],
      ['texte trop long', [{ start: 0, end: 1, text: 'x'.repeat(201) }], 10],
      [
        '5001 lignes',
        Array.from({ length: 5001 }, (_, i) => ({
          start: i,
          end: i + 0.5,
          text: 'x',
        })),
        null,
      ],
    ])('refuse : %s', (_name, cues, duration) => {
      expect(validateCues(cues, duration)).toHaveProperty('error');
    });

    it('accepte 5000 lignes et un média sans durée', () => {
      const cues = Array.from({ length: 5000 }, (_, i) => ({
        start: i,
        end: i + 0.5,
        text: 'x',
      }));
      expect(validateCues(cues, null)).toHaveProperty('cues');
    });
  });

  it('coupe un mot géant et reconnaît les langues', () => {
    expect(splitText('x'.repeat(450)).map((p) => p.length)).toEqual([
      200, 200, 50,
    ]);
    expect(spokenLanguage('fr-CI')).toBe('fr');
    expect(spokenLanguage('EN')).toBe('en');
    expect(spokenLanguage('es')).toBeNull();
  });

  it('présente les pistes publiées', () => {
    expect(
      presentSubtitles('abc', [
        { language: 'en', source: 'TRANSLATION', translated: true },
        { language: 'fr', source: 'EDITED', translated: false },
      ]),
    ).toEqual([
      {
        language: 'en',
        label: 'English',
        auto: true,
        translated: true,
        url: '/api/v1/teachings/abc/subtitles/en.vtt',
      },
      {
        language: 'fr',
        label: 'Français',
        auto: false,
        translated: false,
        url: '/api/v1/teachings/abc/subtitles/fr.vtt',
      },
    ]);
    expect(presentSubtitles('abc', undefined)).toEqual([]);
  });
});

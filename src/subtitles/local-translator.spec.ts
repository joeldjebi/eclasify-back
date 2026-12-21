import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { LocalSubtitleTranslator, ScriptRunner } from './local-translator';
import { ClaudeSubtitleTranslator } from './subtitle-translator';
import {
  Cue,
  distributeSentence,
  groupSentences,
  SENTENCE_MAX_CUES,
} from './subtitle-rules';
import { createSubtitleTranslator } from './subtitles.module';
import { SubtitleError } from './subtitle-error';

const cue = (start: number, end: number, text: string): Cue => ({
  start,
  end,
  text,
});

const config = (values: Record<string, unknown>) =>
  ({
    get: (key: string) => values[key],
  }) as unknown as ConfigService<Env, true>;

describe('phrases pour la traduction locale', () => {
  it('regroupe les morceaux jusqu’à la fin de la phrase', () => {
    const cues = [
      cue(0, 2, 'Car Dieu a tant aimé le monde'),
      cue(2, 4, 'qu’il a donné son Fils unique.'),
      cue(4, 5, 'Amen !'),
      cue(5, 7, 'Ouvrons nos Bibles'),
    ];
    expect(groupSentences(cues)).toEqual([[0, 1], [2], [3]]);
  });

  it('coupe une phrase trop longue', () => {
    const cues = Array.from({ length: 10 }, (_, i) =>
      cue(i, i + 1, `morceau ${i}`),
    );
    const groups = groupSentences(cues);
    expect(groups[0]).toHaveLength(SENTENCE_MAX_CUES);
    expect(groups.flat()).toEqual(cues.map((_, i) => i));
  });

  it('répartit la traduction sur les temps d’origine, sans sous-titre vide', () => {
    const group = [
      cue(0, 2, 'Car Dieu a tant aimé le monde'),
      cue(2, 4, 'qu’il a donné son Fils unique.'),
    ];
    const out = distributeSentence(
      group,
      'For God so loved the world that he gave his only Son.',
    );
    expect(out).toHaveLength(2);
    expect(out[0].start).toBe(0);
    expect(out[0].end).toBe(2);
    expect(out[1]).toMatchObject({ start: 2, end: 4 });
    expect(out.map((c) => c.text).join(' ')).toBe(
      'For God so loved the world that he gave his only Son.',
    );
    expect(out.every((c) => c.text.length > 0)).toBe(true);
  });

  it('moins de mots que de morceaux : morceaux réunis', () => {
    const group = [
      cue(0, 1, 'Alléluia,'),
      cue(1, 2, 'alléluia,'),
      cue(2, 3, 'amen.'),
    ];
    const out = distributeSentence(group, 'Hallelujah!');
    expect(out).toEqual([{ start: 0, end: 3, text: 'Hallelujah!' }]);
    expect(distributeSentence(group, '   ')).toEqual([]);
  });
});

describe('LocalSubtitleTranslator', () => {
  const cues = [
    cue(0, 2, 'Bien-aimés, ouvrons nos Bibles'),
    cue(2, 4, 'dans Jean chapitre 3.'),
    cue(4, 5, 'Amen !'),
  ];

  it('envoie des phrases entières et rend des sous-titres sur les mêmes temps', async () => {
    const calls: { from: string; to: string; texts: string[] }[] = [];
    const runner: ScriptRunner = (input) => {
      const req = JSON.parse(input) as {
        from: string;
        to: string;
        texts: string[];
      };
      calls.push(req);
      const map: Record<string, string> = {
        'Bien-aimés, ouvrons nos Bibles dans Jean chapitre 3.':
          'Beloved, let us open our Bibles in John chapter 3.',
        'Amen !': 'Amen!',
      };
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ texts: req.texts.map((t) => map[t]) }),
        stderr: '',
      });
    };
    const t = new LocalSubtitleTranslator(config({}), runner);
    const out = await t.translate(cues, 'fr', 'en');
    expect(calls).toEqual([
      {
        from: 'fr',
        to: 'en',
        texts: [
          'Bien-aimés, ouvrons nos Bibles dans Jean chapitre 3.',
          'Amen !',
        ],
      },
    ]);
    expect(out.map((c) => [c.start, c.end])).toEqual([
      [0, 2],
      [2, 4],
      [4, 5],
    ]);
    expect(out.map((c) => c.text).join(' ')).toBe(
      'Beloved, let us open our Bibles in John chapter 3. Amen!',
    );
  });

  it('paire de langues absente : erreur définitive lisible', async () => {
    const t = new LocalSubtitleTranslator(config({}), () =>
      Promise.resolve({ code: 3, stdout: '', stderr: 'paire absente' }),
    );
    const error = await t.translate(cues, 'en', 'fr').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SubtitleError);
    expect((error as SubtitleError).retryable).toBe(false);
  });

  it('sortie illisible ou incomplète : erreur à réessayer', async () => {
    for (const stdout of [
      'pas du json',
      JSON.stringify({ texts: ['un seul'] }),
    ]) {
      const t = new LocalSubtitleTranslator(config({}), () =>
        Promise.resolve({ code: 0, stdout, stderr: '' }),
      );
      const error = await t
        .translate(cues, 'fr', 'en')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SubtitleError);
      expect((error as SubtitleError).retryable).toBe(true);
    }
  });

  it('indisponible sans Python ni modèles', () => {
    expect(new LocalSubtitleTranslator(config({})).isAvailable()).toBe(false);
    expect(
      new LocalSubtitleTranslator(
        config({
          ARGOS_PYTHON: '/introuvable/python',
          ARGOS_PACKAGES_DIR: '/introuvable',
        }),
      ).isAvailable(),
    ).toBe(false);
  });
});

describe('choix du traducteur', () => {
  it('auto : Claude avec une clé, sinon le traducteur local gratuit', () => {
    expect(
      createSubtitleTranslator(config({ ANTHROPIC_API_KEY: 'k' })),
    ).toBeInstanceOf(ClaudeSubtitleTranslator);
    expect(createSubtitleTranslator(config({}))).toBeInstanceOf(
      LocalSubtitleTranslator,
    );
  });

  it('forcé : local, claude ou aucun', () => {
    expect(
      createSubtitleTranslator(
        config({ SUBTITLES_TRANSLATOR: 'local', ANTHROPIC_API_KEY: 'k' }),
      ),
    ).toBeInstanceOf(LocalSubtitleTranslator);
    expect(
      createSubtitleTranslator(config({ SUBTITLES_TRANSLATOR: 'claude' })),
    ).toBeInstanceOf(ClaudeSubtitleTranslator);
    expect(
      createSubtitleTranslator(
        config({ SUBTITLES_TRANSLATOR: 'none' }),
      ).isAvailable(),
    ).toBe(false);
  });
});

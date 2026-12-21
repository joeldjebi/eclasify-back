import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble, TTS_SAMPLE_RATE } from './ai-voice';
import {
  isSpeakable,
  MAX_TEMPO,
  MIN_GAP_SEC,
  placeClips,
  sentencesFromCues,
  timingReport,
  VOICE_SPECS,
} from './ai-voice-rules';

describe('voix du doublage automatique', () => {
  it('a une voix d’homme et une voix de femme dans chaque langue, poids positifs', () => {
    for (const lang of ['fr', 'en'] as const) {
      for (const voice of ['male', 'female'] as const) {
        const spec = VOICE_SPECS[lang][voice];
        expect(spec.voices.length).toBeGreaterThan(0);
        expect(spec.voices.every(([, w]) => w > 0)).toBe(true);
        expect(spec.lang.startsWith(lang)).toBe(true);
      }
    }
  });

  it('garde les voix choisies à l’écoute', () => {
    expect(VOICE_SPECS.fr.female.voices).toEqual([['ff_siwis', 1]]);
    expect(VOICE_SPECS.fr.male.voices).toEqual([
      ['ff_siwis', 0.5],
      ['am_michael', 0.5],
    ]);
    expect(VOICE_SPECS.en.male.voices).toEqual([['bm_george', 1]]);
    expect(VOICE_SPECS.en.female.voices).toEqual([['af_bella', 1]]);
  });
});

describe('sous-titres → phrases à lire', () => {
  it('réunit les morceaux d’une même phrase, du début du premier à la fin du dernier', () => {
    const out = sentencesFromCues([
      { start: 1, end: 3, text: 'Beloved, this morning' },
      { start: 3, end: 5, text: 'I want to speak to you.' },
      { start: 6, end: 8, text: 'God has not forgotten your name!' },
    ]);
    expect(out).toEqual([
      {
        start: 1,
        end: 5,
        text: 'Beloved, this morning I want to speak to you.',
      },
      { start: 6, end: 8, text: 'God has not forgotten your name!' },
    ]);
  });

  it('écarte un sous-titre sans aucun mot (« » » seul), qui ne se prononce pas', () => {
    const out = sentencesFromCues([
      { start: 1, end: 3, text: '“Do you love me?”' },
      { start: 3, end: 4, text: '»' },
      { start: 5, end: 6, text: '…' },
      { start: 6, end: 8, text: 'Feed my sheep.' },
    ]);
    expect(out.map((s) => s.text)).toEqual([
      '“Do you love me?”',
      'Feed my sheep.',
    ]);
    expect(isSpeakable('»')).toBe(false);
    expect(isSpeakable('Amen 7')).toBe(true);
  });

  it('écarte les textes vides et remet les sous-titres dans l’ordre', () => {
    const out = sentencesFromCues([
      { start: 6, end: 8, text: 'Second.' },
      { start: 2, end: 3, text: '   ' },
      { start: 1, end: 2, text: 'First.' },
    ]);
    expect(out.map((s) => s.text)).toEqual(['First.', 'Second.']);
  });
});

describe('placement des phrases lues', () => {
  it('une phrase qui tient dans sa place commence avec l’orateur, sans accélération', () => {
    const placed = placeClips(
      [
        { start: 1, seconds: 2 },
        { start: 5, seconds: 1 },
      ],
      10,
    );
    expect(placed).toEqual([
      { at: 1, tempo: 1, seconds: 2 },
      { at: 5, tempo: 1, seconds: 1 },
    ]);
  });

  it('accélère une phrase trop longue, au plus de MAX_TEMPO', () => {
    const [a] = placeClips(
      [
        { start: 0, seconds: 4.4 },
        { start: 4, seconds: 1 },
      ],
      10,
    );
    // 4 s de place moins le silence minimal : 4,4 / 3,88 ≈ 1,13
    expect(a.tempo).toBeCloseTo(4.4 / (4 - MIN_GAP_SEC), 1);
    const [b] = placeClips(
      [
        { start: 0, seconds: 10 },
        { start: 2, seconds: 1 },
      ],
      20,
    );
    expect(b.tempo).toBe(MAX_TEMPO);
  });

  it('ne superpose jamais deux phrases : le retard se rattrape au silence suivant', () => {
    const placed = placeClips(
      [
        { start: 0, seconds: 5 }, // trop long même accéléré
        { start: 2, seconds: 1 },
        { start: 20, seconds: 1 },
      ],
      30,
    );
    for (let i = 1; i < placed.length; i++) {
      expect(placed[i].at).toBeGreaterThanOrEqual(
        placed[i - 1].at + placed[i - 1].seconds + MIN_GAP_SEC - 1e-9,
      );
    }
    expect(placed[2].at).toBe(20); // rattrapé
    const report = timingReport(
      [{ start: 0 }, { start: 2 }, { start: 20 }],
      placed,
    );
    expect(report.lateShare).toBeCloseTo(1 / 3);
    expect(report.fastShare).toBeGreaterThan(0);
  });
});

describe('assemblage de la voix', () => {
  it('place chaque phrase à son temps et complète jusqu’à la fin du message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eclesify-assemble-'));
    try {
      const clip = join(dir, 'a.pcm');
      // 0,1 s de « son » (échantillons à 1000)
      const samples = Math.round(TTS_SAMPLE_RATE * 0.1);
      const buf = Buffer.alloc(samples * 2);
      for (let i = 0; i < samples; i++) buf.writeInt16LE(1000, i * 2);
      writeFileSync(clip, buf);
      const out = join(dir, 'voice.pcm');
      await assemble(
        out,
        [
          { file: clip, at: 0.5 },
          { file: null, at: 0.7 },
          { file: clip, at: 1 },
        ],
        2,
      );
      const data = readFileSync(out);
      expect(data.length).toBe(TTS_SAMPLE_RATE * 2 * 2);
      const at = (sec: number) =>
        data.readInt16LE(Math.round(sec * TTS_SAMPLE_RATE) * 2);
      expect(at(0.25)).toBe(0);
      expect(at(0.55)).toBe(1000);
      expect(at(0.8)).toBe(0);
      expect(at(1.05)).toBe(1000);
      expect(at(1.5)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

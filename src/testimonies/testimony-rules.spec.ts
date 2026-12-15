import {
  capPerKey,
  cleanTestimonyText,
  normalizeReasons,
  SlidingWindowLimiter,
  testimonyDisplayName,
} from './testimony-rules';

describe('Règles des témoignages', () => {
  it('nom affiché : prénom seul ou « Un fidèle »', () => {
    expect(testimonyDisplayName('Awa Marie', false)).toBe('Awa');
    expect(testimonyDisplayName('Awa', true)).toBe('Un fidèle');
    expect(testimonyDisplayName(null, false)).toBe('Un fidèle');
    expect(testimonyDisplayName('  ', false)).toBe('Un fidèle');
  });

  it('texte brut nettoyé', () => {
    expect(
      cleanTestimonyText('  <b>Merci</b>   Seigneur \r\n\n\n\nAmen '),
    ).toBe('Merci Seigneur\n\nAmen');
  });

  it('raisons sans doublon dans l’ordre de référence', () => {
    expect(normalizeReasons(['FREED', 'CONSOLED', 'FREED'])).toEqual([
      'CONSOLED',
      'FREED',
    ]);
  });

  it('au plus N par clé', () => {
    const items = ['a', 'a', 'b', 'a', 'b', 'b', 'c'].map((k, i) => ({ k, i }));
    expect(capPerKey(items, (x) => x.k, 2).map((x) => x.i)).toEqual([
      0, 1, 2, 4, 6,
    ]);
  });

  it('limiteur en fenêtre glissante', () => {
    const l = new SlidingWindowLimiter(2, 1000);
    l.record('u', 0);
    l.record('u', 100);
    expect(l.allows('u', 500)).toBe(false);
    expect(l.allows('v', 500)).toBe(true);
    expect(l.allows('u', 1001)).toBe(true);
  });
});

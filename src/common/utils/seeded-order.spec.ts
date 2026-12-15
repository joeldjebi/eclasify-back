import { rotateBySeed, seededPage, seededShuffle } from './seeded-order';

const items = Array.from({ length: 20 }, (_, i) => ({ id: `id-${i}` }));

describe('seededShuffle', () => {
  it('donne le même ordre pour la même graine', () => {
    expect(seededShuffle(items, 'a')).toEqual(seededShuffle(items, 'a'));
  });

  it('change l’ordre avec une autre graine, sans perdre d’élément', () => {
    const a = seededShuffle(items, 'a');
    const b = seededShuffle(items, 'b');
    expect(a.map((i) => i.id)).not.toEqual(b.map((i) => i.id));
    expect([...b].sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      [...items].sort((x, y) => x.id.localeCompare(y.id)),
    );
  });
});

describe('seededPage', () => {
  it('découpe les pages sans doublon et garde l’ordre mélangé', async () => {
    const load = (ids: string[]) =>
      Promise.resolve([...ids].reverse().map((id) => ({ id })));
    const pages = await Promise.all(
      [0, 7, 14].map((skip) => seededPage(items, 's', { skip, take: 7 }, load)),
    );
    expect(pages.flat()).toEqual(seededShuffle(items, 's'));
  });
});

describe('rotateBySeed', () => {
  const heroes = ['a', 'b', 'c', 'd'];

  it('garde l’ordre relatif (décalage circulaire) et reste stable', () => {
    const r = rotateBySeed(heroes, 's1');
    expect(r).toEqual(rotateBySeed(heroes, 's1'));
    expect([...r, ...r].join('')).toContain(heroes.join(''));
    expect([...r].sort()).toEqual(heroes);
  });

  it('change l’élément de départ selon la graine', () => {
    const firsts = new Set(
      Array.from({ length: 30 }, (_, i) => rotateBySeed(heroes, `g${i}`)[0]),
    );
    expect(firsts.size).toBeGreaterThan(1);
  });

  it('ne touche pas à une liste de 0 ou 1 élément', () => {
    expect(rotateBySeed([], 'x')).toEqual([]);
    expect(rotateBySeed(['a'], 'x')).toEqual(['a']);
  });
});

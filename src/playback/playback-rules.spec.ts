import { isFinished } from './playback-rules';

describe('isFinished (fin d’écoute)', () => {
  it('terminé à partir de 95 % de la durée', () => {
    expect(isFinished(950, 1000)).toBe(true);
    expect(isFinished(949, 1000)).toBe(false);
  });

  it('terminé s’il reste moins de 5 s', () => {
    expect(isFinished(56, 60)).toBe(true);
    // 95 % de 60 s = 57 s ; à 55 s il reste exactement 5 s : pas encore terminé
    expect(isFinished(55, 60)).toBe(false);
  });

  it('non terminé sans durée connue', () => {
    expect(isFinished(5000, null)).toBe(false);
    expect(isFinished(10, 0)).toBe(false);
  });
});

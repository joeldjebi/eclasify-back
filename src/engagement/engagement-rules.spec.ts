import {
  isQualifiedListen,
  qualifyingThresholdSec,
  risingScore,
  trendingScore,
} from './engagement-rules';

describe('Écoute qualifiée', () => {
  it('25 % de la durée', () => {
    expect(qualifyingThresholdSec(1200)).toBe(300);
    expect(isQualifiedListen(299, 1200)).toBe(false);
    expect(isQualifiedListen(300, 1200)).toBe(true);
  });

  it('10 min suffisent pour un long message', () => {
    expect(qualifyingThresholdSec(7200)).toBe(600);
    expect(isQualifiedListen(600, 7200)).toBe(true);
  });

  it('plancher de 30 s pour les extraits courts', () => {
    expect(qualifyingThresholdSec(60)).toBe(30);
    expect(qualifyingThresholdSec(20)).toBe(20);
  });

  it('sans durée connue : 10 min', () => {
    expect(isQualifiedListen(599, null)).toBe(false);
    expect(isQualifiedListen(600, undefined)).toBe(true);
  });
});

describe('Scores de classement', () => {
  it('tendances = auditeurs + 3 × J’aime + 5 × partages ouverts', () => {
    expect(trendingScore({ listeners: 10, likes: 2, openedShares: 1 })).toBe(
      21,
    );
  });

  it('en progression : seuil minimum et croissance lissée', () => {
    expect(risingScore(2, 0)).toBe(0);
    expect(risingScore(5, 5)).toBe(0);
    expect(risingScore(5, 0)).toBeCloseTo(5 / 3);
    expect(risingScore(5, 0)).toBeGreaterThan(risingScore(150, 100));
  });
});

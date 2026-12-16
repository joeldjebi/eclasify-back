import {
  isFinished,
  listenedPercent,
  nextListenedSec,
  reachedTestimonyThreshold,
} from './playback-rules';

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

describe('nextListenedSec (temps réellement écouté)', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const ago = (sec: number) => new Date(now.getTime() - sec * 1000);
  const base = {
    previous: 0,
    positionAfter: 0,
    now,
    live: true,
    durationSec: 600,
  };

  it('ne crédite rien sans durée connue', () => {
    expect(nextListenedSec({ ...base, sent: 100, durationSec: null })).toBe(0);
  });

  it('client à jour : le cumul croît avec le temps écoulé et ne diminue jamais', () => {
    const lastSyncAt = ago(30);
    expect(
      nextListenedSec({ ...base, previous: 100, sent: 130, lastSyncAt }),
    ).toBe(130);
    expect(
      nextListenedSec({ ...base, previous: 100, sent: 50, lastSyncAt }),
    ).toBe(100);
  });

  it('écoute à la vitesse ×2 : 30 s réelles = 60 s de média', () => {
    expect(
      nextListenedSec({
        ...base,
        previous: 100,
        sent: 160,
        lastSyncAt: ago(30),
      }),
    ).toBe(160);
  });

  it('en direct, un cumul qui bondit est borné au rythme crédible', () => {
    // 10 s écoulées : au plus 10 × 3 + 15 = 45 s de plus
    expect(
      nextListenedSec({
        ...base,
        previous: 100,
        sent: 600,
        lastSyncAt: ago(10),
      }),
    ).toBe(145);
    // toute première synchronisation en direct : 120 s au plus
    expect(nextListenedSec({ ...base, sent: 600 })).toBe(120);
  });

  it('synchronisation différée (hors ligne) : acceptée jusqu’à la durée', () => {
    expect(nextListenedSec({ ...base, live: false, sent: 480 })).toBe(480);
    expect(nextListenedSec({ ...base, live: false, sent: 9999 })).toBe(600);
  });

  it('ancien client : une avance régulière compte, un saut non', () => {
    expect(
      nextListenedSec({
        ...base,
        previous: 50,
        positionBefore: 50,
        positionAfter: 80,
        lastSyncAt: ago(30),
      }),
    ).toBe(80);
    expect(
      nextListenedSec({
        ...base,
        previous: 50,
        positionBefore: 50,
        positionAfter: 600,
        lastSyncAt: ago(30),
      }),
    ).toBe(50);
    // reculer ne compte pas non plus
    expect(
      nextListenedSec({
        ...base,
        previous: 50,
        positionBefore: 300,
        positionAfter: 100,
        lastSyncAt: ago(30),
      }),
    ).toBe(50);
  });
});

describe('seuil de 80 %', () => {
  it('pourcentage entier et seuil exact', () => {
    expect(listenedPercent(479, 600)).toBe(79);
    expect(listenedPercent(480, 600)).toBe(80);
    expect(reachedTestimonyThreshold(479, 600)).toBe(false);
    expect(reachedTestimonyThreshold(480, 600)).toBe(true);
    expect(reachedTestimonyThreshold(500, null)).toBe(false);
  });
});

import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  COMPANION_SLOTS,
  companionTexts,
  dayNumber,
  isDue,
  isServerDay,
  localClock,
  pickWeighted,
  plannedMinute,
  slotEnd,
  typeWeight,
} from './push-companion.rules';
import { PushCompanionService } from './push-companion.service';
import { preferenceOf } from './push.service';

describe('règles de l’accompagnement', () => {
  it('heure et date locales selon le fuseau du pays', () => {
    const now = new Date('2026-12-21T23:30:00Z');
    expect(localClock(now, 'Africa/Abidjan')).toEqual({
      date: '2026-12-21',
      minute: 23 * 60 + 30,
    });
    // Kinshasa (UTC+1) : déjà le lendemain
    expect(localClock(now, 'Africa/Kinshasa')).toEqual({
      date: '2026-12-22',
      minute: 30,
    });
    // Fuseau inconnu : celui d'Abidjan
    expect(localClock(now, 'Nulle/Part').date).toBe('2026-12-21');
  });

  it('jours impairs pour le serveur, pairs pour l’app', () => {
    expect(dayNumber('1970-01-02')).toBe(1);
    const a = isServerDay('2026-12-21');
    expect(isServerDay('2026-12-22')).toBe(!a);
  });

  it('minute prévue : dans une plage calme, stable pour un fidèle et un jour', () => {
    const minutes = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const m = plannedMinute(`user-${i}`, '2026-12-21');
      expect(COMPANION_SLOTS.some(([s, e]) => m >= s && m < e)).toBe(true);
      expect(plannedMinute(`user-${i}`, '2026-12-21')).toBe(m);
      minutes.add(m);
    }
    // Les fidèles ne reçoivent pas tous leur notification à la même heure
    expect(minutes.size).toBeGreaterThan(50);
    expect(slotEnd(12 * 60 + 10)).toBe(14 * 60);
  });

  it('envoi dû : minute prévue passée, avant la fin de la plage, jamais la nuit', () => {
    const user = 'fidele-1';
    // Un jour du serveur
    let date = '2026-12-21';
    if (!isServerDay(date)) date = '2026-12-22';
    const planned = plannedMinute(user, date);
    const at = (minute: number) =>
      new Date(
        `${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00Z`,
      );
    expect(isDue(user, at(planned - 1), 'Africa/Abidjan')).toBe(false);
    expect(isDue(user, at(planned), 'Africa/Abidjan')).toBe(true);
    expect(isDue(user, at(slotEnd(planned)), 'Africa/Abidjan')).toBe(false);
    expect(isDue(user, at(3 * 60), 'Africa/Abidjan')).toBe(false);
  });

  it('tirage pondéré : un type jamais ouvert devient rare', () => {
    expect(typeWeight(undefined)).toBe(0.5);
    expect(typeWeight({ sent: 10, opened: 0 })).toBeCloseTo(1 / 12);
    const candidates = [
      { type: 'popular' as const },
      { type: 'testimony' as const },
    ];
    const stats = {
      popular: { sent: 10, opened: 0 },
      testimony: { sent: 10, opened: 8 },
    };
    let popular = 0;
    for (let i = 0; i < 1000; i++) {
      if (pickWeighted(candidates, stats, i / 1000)?.type === 'popular') {
        popular++;
      }
    }
    expect(popular).toBeGreaterThan(50);
    expect(popular).toBeLessThan(150);
    expect(pickWeighted([], stats, 0.5)).toBeNull();
  });

  it('textes FR et EN, sans contenu personnel', () => {
    const popular = companionTexts({
      type: 'popular',
      teachingId: 't1',
      title: 'La foi qui déplace les montagnes',
      church: 'Assemblée Source de Vie',
    });
    expect(popular.title).toBe(
      'Le plus écouté cette semaine à Assemblée Source de Vie',
    );
    expect(popular.bodyEn).toBe('“La foi qui déplace les montagnes”');
    const one = companionTexts({
      type: 'testimony',
      teachingId: 't1',
      title: 'La croix',
      count: 1,
    });
    expect(one.body).toBe(
      'Un nouveau témoignage sur « La croix », que vous avez écouté.',
    );
    const many = companionTexts({
      type: 'testimony',
      teachingId: 't1',
      title: 'La croix',
      count: 3,
    });
    expect(many.bodyEn).toBe(
      '3 new testimonies on “La croix”, which you listened to.',
    );
  });

  it('préférences : tout est actif par défaut, un type coupé est rendu false', () => {
    expect(preferenceOf(true, [])).toEqual({
      enabled: true,
      companion: { popular: true, testimony: true },
    });
    expect(preferenceOf(true, ['testimony']).companion.testimony).toBe(false);
  });
});

// ─────────────────────── Service, base simulée ───────────────────────

const NOW = new Date('2026-12-21T12:00:00Z');

interface Setup {
  /** Fidèles qui ont reçu une notification automatique dans les 24 h */
  recent?: string[];
  /** Accompagnements reçus cette semaine */
  week?: Record<string, number>;
  /** Contenus déjà annoncés */
  sent?: { userId: string; contentId: string }[];
  /** Écoutes de la semaine par message */
  listens?: Record<string, number>;
  /** Églises suivies */
  follows?: { userId: string; organizationId: string }[];
  /** Messages écoutés par chaque fidèle */
  played?: { userId: string; teachingId: string; completed?: boolean }[];
  /** Témoignages publiés cette semaine */
  testimonies?: { teachingId: string; userId: string }[];
  /** Réservations déjà prises (autre serveur) */
  taken?: string[];
}

function build(setup: Setup = {}) {
  const campaigns: Record<string, any>[] = [];
  const claims: Record<string, any>[] = [];
  const teachings = [
    { id: 't1', title: 'La croix', org: 'org1', church: 'Église A' },
    { id: 't2', title: 'Le pardon', org: 'org1', church: 'Église A' },
    { id: 't3', title: 'La prière', org: 'org2', church: 'Église B' },
  ];
  const prisma = {
    pushDelivery: {
      findMany: jest.fn(() =>
        Promise.resolve((setup.recent ?? []).map((userId) => ({ userId }))),
      ),
      createMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    pushCompanionSend: {
      groupBy: jest.fn(() =>
        Promise.resolve(
          Object.entries(setup.week ?? {}).map(([userId, n]) => ({
            userId,
            _count: { _all: n },
          })),
        ),
      ),
      findMany: jest.fn((args: { where: { campaignId?: unknown } }) =>
        Promise.resolve(args.where.campaignId ? [] : (setup.sent ?? [])),
      ),
      create: jest.fn((args: { data: Record<string, any> }) => {
        if ((setup.taken ?? []).includes(args.data.userId)) {
          return Promise.reject(
            Object.assign(new Error('dup'), { code: 'P2002' }),
          );
        }
        claims.push(args.data);
        return Promise.resolve(args.data);
      }),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    pushCampaignOpen: { findMany: jest.fn(() => Promise.resolve([])) },
    listen: {
      groupBy: jest.fn(() =>
        Promise.resolve(
          Object.entries(setup.listens ?? {}).map(([teachingId, n]) => ({
            teachingId,
            _count: { _all: n },
          })),
        ),
      ),
    },
    teaching: {
      findMany: jest.fn((args: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          teachings
            .filter((t) => args.where.id.in.includes(t.id))
            .map((t) => ({
              id: t.id,
              title: t.title,
              branch: {
                organizationId: t.org,
                organization: { name: t.church },
              },
            })),
        ),
      ),
    },
    follow: {
      findMany: jest.fn(() =>
        Promise.resolve(
          (setup.follows ?? []).map((f) => ({ ...f, branch: null })),
        ),
      ),
    },
    servantFollow: { findMany: jest.fn(() => Promise.resolve([])) },
    playbackProgress: {
      findMany: jest.fn((args: { where: { completed?: boolean } }) =>
        Promise.resolve(
          (setup.played ?? [])
            .filter((p) => !args.where.completed || p.completed)
            .map((p) => ({
              ...p,
              teaching: {
                title: teachings.find((t) => t.id === p.teachingId)?.title,
              },
            })),
        ),
      ),
    },
    testimony: {
      findMany: jest.fn(() => Promise.resolve(setup.testimonies ?? [])),
    },
    pushDevice: {
      findMany: jest.fn((args: { where: { userId: { in: string[] } } }) =>
        Promise.resolve(
          args.where.userId.in.map((userId) => ({
            userId,
            token: `tok-${userId}`,
            locale: 'fr',
          })),
        ),
      ),
    },
    pushCampaign: {
      create: jest.fn((args: { data: Record<string, any> }) => {
        campaigns.push(args.data);
        return Promise.resolve({ id: `c${campaigns.length}`, ...args.data });
      }),
    },
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'PUSH_COMPANION_MAX_PER_WEEK' ? 2 : undefined,
    ),
  };
  const service = new PushCompanionService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService<any, true>,
  );
  const user = (id: string, muted: string[] = []) => ({
    id,
    timeZone: 'Africa/Abidjan',
    muted: new Set(muted),
  });
  return { service, prisma, campaigns, claims, user };
}

describe('PushCompanionService', () => {
  it('le plus écouté d’une église suivie, sans ce que le fidèle a déjà écouté', async () => {
    const { service, campaigns, claims, user } = build({
      listens: { t1: 20, t2: 8, t3: 50 },
      follows: [{ userId: 'u1', organizationId: 'org1' }],
      played: [{ userId: 'u1', teachingId: 't1' }],
    });
    expect(await service.serve([user('u1')], NOW)).toBe(1);
    expect(claims).toEqual([
      expect.objectContaining({
        userId: 'u1',
        type: 'popular',
        contentId: 't2',
        localDate: '2026-12-21',
      }),
    ]);
    expect(campaigns[0]).toMatchObject({
      kind: 'COMPANION',
      title: 'Le plus écouté cette semaine à Église A',
      body: '« Le pardon »',
      route: 'eclesify://app/t/t2',
      dataType: 'companion',
    });
  });

  it('moins de 3 écoutes : pas « populaire »', async () => {
    const { service, campaigns } = build({
      listens: { t1: 2 },
      follows: [{ userId: 'u1', organizationId: 'org1' }],
    });
    expect(await service.serve([build().user('u1')], NOW)).toBe(0);
    expect(campaigns).toHaveLength(0);
  });

  it('témoignages des autres sur un message écouté jusqu’au bout', async () => {
    const { service, campaigns, user } = build({
      played: [
        { userId: 'u1', teachingId: 't3', completed: true },
        { userId: 'u2', teachingId: 't3', completed: false },
      ],
      testimonies: [
        { teachingId: 't3', userId: 'u9' },
        { teachingId: 't3', userId: 'u8' },
        { teachingId: 't3', userId: 'u1' }, // le sien ne compte pas
      ],
    });
    expect(await service.serve([user('u1'), user('u2')], NOW)).toBe(1);
    expect(campaigns[0]).toMatchObject({
      title: 'Ce message a touché des vies',
      body: '2 nouveaux témoignages sur « La prière », que vous avez écouté.',
    });
  });

  it('garde-fous : notification dans les 24 h, plafond de la semaine, type coupé, contenu déjà annoncé', async () => {
    const { service, campaigns, user } = build({
      listens: { t1: 20 },
      follows: ['u1', 'u2', 'u3', 'u4'].map((userId) => ({
        userId,
        organizationId: 'org1',
      })),
      recent: ['u1'],
      week: { u2: 2 },
      sent: [{ userId: 'u4', contentId: 't1' }],
    });
    expect(
      await service.serve(
        [user('u1'), user('u2'), user('u3', ['popular']), user('u4')],
        NOW,
      ),
    ).toBe(0);
    expect(campaigns).toHaveLength(0);
  });

  it('un seul envoi par jour : réservation déjà prise par un autre serveur', async () => {
    const { service, campaigns, user } = build({
      listens: { t1: 20 },
      follows: [
        { userId: 'u1', organizationId: 'org1' },
        { userId: 'u2', organizationId: 'org1' },
      ],
      taken: ['u1'],
    });
    expect(await service.serve([user('u1'), user('u2')], NOW)).toBe(1);
    // Même contenu : une seule campagne pour les fidèles concernés
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0].recipientCount).toBe(1);
  });
});

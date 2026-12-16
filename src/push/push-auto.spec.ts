import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import {
  AutoItem,
  buildRoute,
  buildTexts,
  PushAutoService,
} from './push-auto.service';

const NOW = new Date('2026-12-16T10:00:00Z');

const item = (id: string, over: Partial<AutoItem> = {}): AutoItem => ({
  id,
  type: 'teaching',
  organizationId: 'org1',
  organizationSlug: 'mpv',
  branchId: 'br1',
  preacherId: 'pr1',
  church: 'Ministère Parole Vivante',
  title: `Message ${id}`,
  preacher: 'Pasteur Paul',
  ...over,
});

interface Setup {
  followers?: Record<string, string[]>; // itemId non utilisé : tous les follow.findMany renvoient ceci
  follows?: string[];
  usage?: { user_id: string; total: number; discovery: number }[];
  noFollowUsers?: string[];
  topOrgs?: string[];
  config?: Record<string, unknown>;
}

function build(setup: Setup = {}) {
  const campaigns: { id: string; data: Record<string, any> }[] = [];
  const deliveries: { campaignId: string; userId: string; token: string }[] =
    [];
  const prisma = {
    follow: {
      findMany: jest.fn(() =>
        Promise.resolve((setup.follows ?? []).map((userId) => ({ userId }))),
      ),
      groupBy: jest.fn((args: { by: string[] }) => {
        if (args.by[0] === 'organizationId') {
          return Promise.resolve(
            (setup.topOrgs ?? []).map((organizationId, i) => ({
              organizationId,
              _count: { _all: 100 - i },
            })),
          );
        }
        return Promise.resolve([]);
      }),
    },
    branch: { findMany: jest.fn(() => Promise.resolve([{ id: 'br1' }])) },
    user: {
      findMany: jest.fn(() =>
        Promise.resolve((setup.noFollowUsers ?? []).map((id) => ({ id }))),
      ),
    },
    $queryRaw: jest.fn(() => Promise.resolve(setup.usage ?? [])),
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
        const c = { id: `c${campaigns.length + 1}`, data: args.data };
        campaigns.push(c);
        return Promise.resolve({ id: c.id });
      }),
      update: jest.fn(() => Promise.resolve({})),
      updateMany: jest.fn(() => Promise.resolve({ count: 0 })),
    },
    pushDelivery: {
      createMany: jest.fn(
        (args: {
          data: { campaignId: string; userId: string; token: string }[];
        }) => {
          deliveries.push(...args.data);
          return Promise.resolve({ count: args.data.length });
        },
      ),
    },
    teaching: { findMany: jest.fn(), updateMany: jest.fn() },
    liveStream: {
      findMany: jest.fn(() => Promise.resolve([])),
      updateMany: jest.fn(),
    },
  };
  const values: Record<string, unknown> = {
    NODE_ENV: 'test',
    PUSH_AUTO_ENABLED: true,
    PUSH_AUTO_MAX_PER_DAY: 5,
    PUSH_AUTO_GROUP_WINDOW_MIN: 3,
    PUSH_AUTO_DISCOVERY_TOP: 10,
    ...setup.config,
  };
  const config = { get: (k: string) => values[k] } as unknown as ConfigService<
    never,
    true
  >;
  const service = new PushAutoService(
    prisma as unknown as PrismaService,
    config,
  );
  return { service, prisma, campaigns, deliveries };
}

describe('PushAutoService : textes et routes', () => {
  it('un enseignement : titre court FR/EN et route /t/<id>', () => {
    const t = buildTexts([item('t1')]);
    expect(t.title).toBe('Nouveau message de Ministère Parole Vivante');
    expect(t.body).toBe('Message t1 — Pasteur Paul');
    expect(t.titleEn).toBe('New message from Ministère Parole Vivante');
    expect(buildRoute([item('t1')])).toBe('eclesify://app/t/t1');
  });
  it('plusieurs messages : regroupés, route vers l’église', () => {
    const items = [item('t1'), item('t2'), item('t3')];
    expect(buildTexts(items).title).toBe(
      '3 nouveaux messages de Ministère Parole Vivante',
    );
    expect(buildTexts(items).titleEn).toContain('3 new messages from');
    expect(buildRoute(items)).toBe('eclesify://app/home/org/mpv');
  });
  it('live : « est en direct » et route /live/<id>', () => {
    const live = item('l1', { type: 'live', preacher: null });
    expect(buildTexts([live]).title).toBe(
      'Ministère Parole Vivante est en direct',
    );
    expect(buildTexts([live]).titleEn).toContain('is live');
    expect(buildRoute([live])).toBe('eclesify://app/live/l1');
  });
});

describe('PushAutoService : déclenchement', () => {
  it('ne fait rien si PUSH_AUTO_ENABLED est faux', async () => {
    const { service, prisma } = build({ config: { PUSH_AUTO_ENABLED: false } });
    expect(await service.scan(NOW)).toBe(0);
    expect(prisma.teaching.findMany).not.toHaveBeenCalled();
  });

  it('actif par défaut hors tests, inactif en tests si non précisé', () => {
    expect(
      build({ config: { PUSH_AUTO_ENABLED: undefined, NODE_ENV: 'test' } })
        .service.enabled,
    ).toBe(false);
    expect(
      build({
        config: { PUSH_AUTO_ENABLED: undefined, NODE_ENV: 'production' },
      }).service.enabled,
    ).toBe(true);
  });

  it('une publication devenue visible est prise en charge une fois et notifiée aux abonnés', async () => {
    const { service, prisma, campaigns, deliveries } = build({
      follows: ['u1', 'u2'],
    });
    prisma.teaching.findMany.mockResolvedValue([
      {
        id: 't1',
        title: 'La foi',
        branchId: 'br1',
        preacherId: 'pr1',
        preacher: { firstName: 'Paul', lastName: 'Kouassi' },
        branch: {
          organization: { id: 'org1', name: 'MPV', slug: 'mpv' },
        },
      },
    ]);
    prisma.teaching.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValue({ count: 0 });
    expect(await service.scan(NOW)).toBe(1);
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0].data).toMatchObject({
      kind: 'AUTO',
      route: 'eclesify://app/t/t1',
      dataType: 'teaching',
      status: 'SENDING',
    });
    expect(deliveries.map((d) => d.userId).sort()).toEqual(['u1', 'u2']);
    // Seconde passe : déjà pris en charge (updateMany → 0), rien de plus
    expect(await service.scan(NOW)).toBe(0);
    expect(campaigns).toHaveLength(1);
  });

  it('un live qui démarre notifie les abonnés (type live)', async () => {
    const { service, prisma, campaigns } = build({ follows: ['u1'] });
    prisma.liveStream.findMany.mockResolvedValue([
      {
        id: 'l1',
        title: 'Culte du dimanche',
        branchId: null,
        organization: { id: 'org1', name: 'MPV', slug: 'mpv' },
        branch: null,
      },
    ] as never);
    prisma.liveStream.updateMany.mockResolvedValue({ count: 1 });
    prisma.teaching.findMany.mockResolvedValue([]);
    await service.scan(NOW);
    expect(campaigns[0].data).toMatchObject({
      kind: 'AUTO',
      title: 'MPV est en direct',
      route: 'eclesify://app/live/l1',
      dataType: 'live',
    });
  });
});

describe('PushAutoService : dédoublonnage, plafond, regroupement', () => {
  it('un fidèle qui suit l’église ET le pasteur reçoit une seule notification', async () => {
    const { service, campaigns, deliveries } = build({ follows: ['u1'] });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
  });

  it('regroupe plusieurs messages d’une église en une seule notification', async () => {
    const { service, campaigns, deliveries } = build({ follows: ['u1'] });
    await service.dispatch([item('t1'), item('t2'), item('t3')], NOW);
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0].data.title).toBe(
      '3 nouveaux messages de Ministère Parole Vivante',
    );
    expect(deliveries).toHaveLength(1);
  });

  it('plafond quotidien : un fidèle au maximum n’est pas notifié', async () => {
    const { service, campaigns, deliveries } = build({
      follows: ['u1', 'u2'],
      usage: [{ user_id: 'u1', total: 5, discovery: 0 }],
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(1);
    expect(deliveries.map((d) => d.userId)).toEqual(['u2']);
  });

  it('plafond configurable (PUSH_AUTO_MAX_PER_DAY)', async () => {
    const { service, campaigns } = build({
      follows: ['u1'],
      usage: [{ user_id: 'u1', total: 2, discovery: 0 }],
      config: { PUSH_AUTO_MAX_PER_DAY: 2 },
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(0);
  });
});

describe('PushAutoService : fidèles sans abonnement', () => {
  it('reçoivent les publications d’une église du top (1 par jour)', async () => {
    const { service, campaigns, deliveries } = build({
      follows: [],
      noFollowUsers: ['n1', 'n2'],
      topOrgs: ['org1'],
      usage: [{ user_id: 'n2', total: 1, discovery: 1 }],
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0].data.kind).toBe('AUTO_DISCOVERY');
    // n2 a déjà reçu une découverte dans les dernières 24 h
    expect(deliveries.map((d) => d.userId)).toEqual(['n1']);
  });

  it('ne reçoivent rien si l’église n’est pas dans le top', async () => {
    const { service, campaigns } = build({
      noFollowUsers: ['n1'],
      topOrgs: ['autre'],
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(0);
  });

  it('découverte désactivée avec PUSH_AUTO_DISCOVERY_TOP=0', async () => {
    const { service, campaigns } = build({
      noFollowUsers: ['n1'],
      topOrgs: ['org1'],
      config: { PUSH_AUTO_DISCOVERY_TOP: 0 },
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(0);
  });

  it('respecte aussi le plafond quotidien global', async () => {
    const { service, campaigns } = build({
      noFollowUsers: ['n1'],
      topOrgs: ['org1'],
      usage: [{ user_id: 'n1', total: 5, discovery: 0 }],
    });
    await service.dispatch([item('t1')], NOW);
    expect(campaigns).toHaveLength(0);
  });
});

import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { CompanionAppStatsDto } from './push.dto';
import { PushCompanionStatsService } from './push-companion-stats.service';

const NOW = new Date('2026-12-21T12:00:00Z');

function build(
  opts: {
    sends?: { userId: string; type: string; campaignId: string }[];
    opens?: { campaignId: string; userId: string }[];
    app?: { type: string; sent: number; opened: number }[];
    lastDelivery?: Date | null;
  } = {},
) {
  type Upsert = {
    where: unknown;
    create: { day: string; sent: number; opened: number };
    update: unknown;
  };
  const upserts: Upsert[] = [];
  const prisma = {
    pushCompanionAppStat: {
      upsert: jest.fn((args: Upsert) => {
        upserts.push(args);
        return Promise.resolve({});
      }),
      groupBy: jest.fn(() =>
        Promise.resolve(
          (opts.app ?? []).map((a) => ({
            type: a.type,
            _sum: { sent: a.sent, opened: a.opened },
          })),
        ),
      ),
    },
    pushCompanionSend: {
      findMany: jest.fn(() => Promise.resolve(opts.sends ?? [])),
    },
    pushCampaignOpen: {
      findMany: jest.fn(() => Promise.resolve(opts.opens ?? [])),
    },
    pushDelivery: {
      findFirst: jest.fn(() =>
        Promise.resolve(
          opts.lastDelivery ? { createdAt: opts.lastDelivery } : null,
        ),
      ),
    },
  };
  const service = new PushCompanionStatsService(
    prisma as unknown as PrismaService,
  );
  return { service, prisma, upserts };
}

const dto = (items: unknown[], platform = 'ios') =>
  plainToInstance(CompanionAppStatsDto, { platform, items });

describe('PushCompanionStatsService', () => {
  it('ajoute les compteurs du téléphone à ceux du jour, par type et plateforme', async () => {
    const { service, upserts } = build();
    const res = await service.recordApp(
      dto([
        { date: '2026-12-21', type: 'resume', sent: 1, opened: 1 },
        { date: '2026-12-21', type: 'resume', sent: 1, opened: 0 },
        { date: '2026-12-17', type: 'needs', sent: 1, opened: 0 },
        { date: '2026-12-13', type: 'needs', sent: 0, opened: 0 },
      ]),
      NOW,
    );
    expect(res.recorded).toBe(3);
    expect(upserts).toHaveLength(2); // la ligne vide n'est pas écrite
    expect(upserts[0]).toMatchObject({
      where: {
        day_type_platform: {
          day: '2026-12-21',
          type: 'resume',
          platform: 'ios',
        },
      },
      create: { sent: 2, opened: 1 },
      update: { sent: { increment: 2 }, opened: { increment: 1 } },
    });
  });

  it('ignore les dates futures et trop anciennes', async () => {
    const { service, upserts } = build();
    await service.recordApp(
      dto([
        { date: '2026-12-22', type: 'resume', sent: 1, opened: 0 }, // fuseau : toléré
        { date: '2026-12-25', type: 'resume', sent: 1, opened: 0 },
        { date: '2026-10-01', type: 'needs', sent: 1, opened: 0 },
      ]),
      NOW,
    );
    expect(upserts.map((u) => u.create.day)).toEqual(['2026-12-22']);
    await expect(
      service.recordApp(
        dto([{ date: '2025-01-01', type: 'needs', sent: 1, opened: 0 }]),
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuse un type inconnu, de grands nombres ou trop de lignes', async () => {
    const errors = async (d: CompanionAppStatsDto) =>
      (await validate(d)).length;
    expect(
      await errors(
        dto([{ date: '2026-12-21', type: 'resume', sent: 1, opened: 0 }]),
      ),
    ).toBe(0);
    expect(
      await errors(
        dto([{ date: '2026-12-21', type: 'deuil', sent: 1, opened: 0 }]),
      ),
    ).toBeGreaterThan(0);
    expect(
      await errors(
        dto([{ date: '2026-12-21', type: 'needs', sent: 500, opened: 0 }]),
      ),
    ).toBeGreaterThan(0);
    expect(
      await errors(
        dto(
          Array.from({ length: 63 }, () => ({
            date: '2026-12-21',
            type: 'needs',
            sent: 1,
            opened: 0,
          })),
        ),
      ),
    ).toBeGreaterThan(0);
    expect(
      await errors(
        dto([{ date: '21/12/2026', type: 'needs', sent: 1, opened: 0 }]),
      ),
    ).toBeGreaterThan(0);
  });

  it('tableau : serveur (ouverture par fidèle) et app (compteurs), avec le taux', async () => {
    const { service } = build({
      sends: [
        { userId: 'u1', type: 'popular', campaignId: 'c1' },
        { userId: 'u2', type: 'popular', campaignId: 'c1' },
        { userId: 'u3', type: 'testimony', campaignId: 'c2' },
      ],
      opens: [{ campaignId: 'c1', userId: 'u2' }],
      app: [{ type: 'resume', sent: 10, opened: 4 }],
    });
    const res = await service.summary(30, NOW);
    expect(res.types).toEqual([
      { type: 'popular', source: 'server', sent: 2, opened: 1, rate: 0.5 },
      { type: 'testimony', source: 'server', sent: 1, opened: 0, rate: 0 },
      { type: 'resume', source: 'app', sent: 10, opened: 4, rate: 0.4 },
      { type: 'needs', source: 'app', sent: 0, opened: 0, rate: null },
    ]);
  });

  it('dernière notification de publication : messages et directs seulement', async () => {
    const at = new Date('2026-12-21T09:00:00Z');
    const { service, prisma } = build({ lastDelivery: at });
    expect(await service.lastPublicationAt('u1')).toEqual(at);
    const calls = prisma.pushDelivery.findFirst.mock.calls as unknown as [
      { where: { userId: string; campaign: unknown } },
    ][];
    expect(calls[0][0].where.userId).toBe('u1');
    expect(calls[0][0].where.campaign).toEqual({
      kind: { in: ['AUTO', 'AUTO_DISCOVERY'] },
    });
  });
});

import { PushCampaignsService } from './push-campaigns.service';
import { PushCampaignListQueryDto } from './dto/push.dto';

function setup() {
  const findMany = jest.fn<Promise<unknown[]>, [unknown]>(() =>
    Promise.resolve([]),
  );
  const count = jest.fn<Promise<number>, [unknown]>(() => Promise.resolve(0));
  const prisma = { pushCampaign: { findMany, count } };
  const service = new PushCampaignsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { available: true, name: 'log' } as never,
  );
  return { service, findMany };
}

const query = (q: Partial<PushCampaignListQueryDto>) =>
  Object.assign(new PushCampaignListQueryDto(), q);

describe('PushCampaignsService.list', () => {
  it('trie par date décroissante par défaut', async () => {
    const { service, findMany } = setup();
    await service.list(query({}));
    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.where).toEqual({ kind: { not: 'TRANSACTIONAL' } });
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }]);
  });

  it('combine type, statut, recherche et période', async () => {
    const { service, findMany } = setup();
    await service.list(
      query({
        kind: 'auto',
        status: 'DONE',
        q: ' culte ',
        from: '2026-12-01',
        to: '2026-12-15',
        sort: 'openedCount',
        order: 'asc',
      }),
    );
    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.where).toEqual({
      kind: { in: ['AUTO', 'AUTO_DISCOVERY', 'COMPANION'] },
      status: 'DONE',
      OR: [
        { title: { contains: 'culte', mode: 'insensitive' } },
        { body: { contains: 'culte', mode: 'insensitive' } },
      ],
      createdAt: {
        gte: new Date('2026-12-01'),
        lt: new Date('2026-12-16'),
      },
    });
    expect(args.orderBy).toEqual([
      { openedCount: 'asc' },
      { createdAt: 'desc' },
    ]);
  });
});

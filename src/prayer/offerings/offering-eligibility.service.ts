import { Injectable } from '@nestjs/common';
import { PaymentStatus, PaymentType } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { offeringBlock } from './offering-rules';

interface RequestLike {
  id: string;
  status: string;
  testimony: object | null;
  intercessors: { id: string; inactive: boolean; endReason: string | null }[];
}

/**
 * Ajoute à « Mes demandes » ce qu'il faut pour proposer une offrande : `canOffer` et `offeredTotal`
 * (montant déjà donné à cet intercesseur sur cette demande, paiements réussis) pour chaque intercesseur.
 */
@Injectable()
export class OfferingEligibilityService {
  constructor(private readonly prisma: PrismaService) {}

  async decorate<T extends RequestLike>(items: T[]): Promise<T[]> {
    const withTeam = items.filter((r) => r.intercessors.length > 0);
    const totals = new Map<string, number>();
    if (withTeam.length > 0) {
      const rows = await this.prisma.payment.groupBy({
        by: ['prayerRequestId', 'intercessorId'],
        where: {
          type: PaymentType.INTERCESSOR_OFFERING,
          status: PaymentStatus.SUCCEEDED,
          prayerRequestId: { in: withTeam.map((r) => r.id) },
        },
        _sum: { amount: true },
      });
      for (const r of rows) {
        totals.set(
          `${r.prayerRequestId}:${r.intercessorId}`,
          Number(r._sum.amount ?? 0),
        );
      }
    }
    return items.map((r) => ({
      ...r,
      intercessors: r.intercessors.map((i) => ({
        ...i,
        canOffer:
          offeringBlock({
            requestStatus: r.status,
            hasTestimony: r.testimony !== null && r.testimony !== undefined,
            commitment: { endReason: i.endReason },
            intercessorStatus: i.inactive ? 'SUSPENDED' : 'VERIFIED',
          }) === null,
        offeredTotal: totals.get(`${r.id}:${i.id}`) ?? 0,
      })),
    }));
  }
}

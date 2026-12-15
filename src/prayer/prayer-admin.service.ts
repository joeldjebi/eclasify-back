import { Injectable } from '@nestjs/common';
import { PrayerStatus, PrayerWallStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const DAY_MS = 24 * 60 * 60_000;

/** Statistiques globales pour le Super Admin : jamais le contenu des demandes privées. */
@Injectable()
export class PrayerAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async stats() {
    const since = (days: number) => new Date(Date.now() - days * DAY_MS);
    const [
      byStatus,
      last7,
      last30,
      reported,
      withContact,
      churches,
      wallByStatus,
      wallHidden,
      wallPrayers,
    ] = await Promise.all([
      this.prisma.prayerRequest.groupBy({
        by: ['status'],
        _count: { _all: true },
        _sum: { prayedCount: true },
      }),
      this.prisma.prayerRequest.count({
        where: { createdAt: { gte: since(7) } },
      }),
      this.prisma.prayerRequest.count({
        where: { createdAt: { gte: since(30) } },
      }),
      this.prisma.prayerRequest.count({
        where: { abuseReportedAt: { not: null } },
      }),
      this.prisma.prayerRequest.count({ where: { contactMe: true } }),
      this.prisma.prayerRequest.groupBy({ by: ['organizationId'] }),
      this.prisma.prayerWallPost.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.prayerWallPost.count({ where: { isHidden: true } }),
      this.prisma.prayerWallPrayer.count(),
    ]);
    const statuses: Record<PrayerStatus, number> = {
      RECEIVED: 0,
      PRAYED: 0,
      ANSWERED: 0,
      CLOSED: 0,
    };
    let prayedTimes = 0;
    for (const g of byStatus) {
      statuses[g.status] = g._count._all;
      prayedTimes += g._sum.prayedCount ?? 0;
    }
    const wall: Record<PrayerWallStatus, number> = {
      PENDING: 0,
      APPROVED: 0,
      REJECTED: 0,
    };
    for (const g of wallByStatus) wall[g.status] = g._count._all;
    return {
      requests: {
        total: Object.values(statuses).reduce((a, b) => a + b, 0),
        byStatus: statuses,
        last7Days: last7,
        last30Days: last30,
        prayedTimes,
        reportedAsAbusive: reported,
        contactRequested: withContact,
        churchesConcerned: churches.length,
      },
      wall: {
        byStatus: wall,
        hidden: wallHidden,
        prayers: wallPrayers,
      },
    };
  }
}

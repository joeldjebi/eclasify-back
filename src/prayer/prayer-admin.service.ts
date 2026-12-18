import { Injectable } from '@nestjs/common';
import {
  IntercessionStatus,
  PrayerStatus,
  PrayerWallStatus,
  TestimonyStatus,
  VerificationStatus,
} from '../generated/prisma/client';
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
      toIntercessors,
      intercessorsByStatus,
      activeCommitments,
      checkIns,
      intercessorReports,
      activePenalties,
      wallPendingIntercessors,
      testimonyByStatus,
      testimonyPrivate,
      testimonyHidden,
      testimonyReports,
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
      this.prisma.prayerRequest.groupBy({
        by: ['organizationId'],
        where: { organizationId: { not: null } },
      }),
      this.prisma.prayerWallPost.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.prayerWallPost.count({ where: { isHidden: true } }),
      this.prisma.prayerWallPrayer.count(),
      this.prisma.prayerRequest.count({ where: { toIntercessors: true } }),
      this.prisma.intercessorProfile.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.intercessorCommitment.count({
        where: { status: IntercessionStatus.ACTIVE },
      }),
      this.prisma.intercessorCheckIn.count(),
      this.prisma.intercessorReport.count(),
      this.prisma.prayerRequestPenalty.count({
        where: { until: { gt: new Date() } },
      }),
      this.prisma.prayerWallPost.count({
        where: { organizationId: null, status: PrayerWallStatus.PENDING },
      }),
      this.prisma.prayerTestimony.groupBy({
        by: ['status'],
        where: { publicConsent: true },
        _count: { _all: true },
      }),
      this.prisma.prayerTestimony.count({ where: { publicConsent: false } }),
      this.prisma.prayerTestimony.count({
        where: { publicConsent: true, isHidden: true },
      }),
      this.prisma.prayerTestimonyReport.count(),
    ]);
    const testimonies: Record<TestimonyStatus, number> = {
      PENDING: 0,
      APPROVED: 0,
      REJECTED: 0,
    };
    for (const g of testimonyByStatus) testimonies[g.status] = g._count._all;
    const intercessors: Record<VerificationStatus, number> = {
      PENDING: 0,
      VERIFIED: 0,
      REJECTED: 0,
      SUSPENDED: 0,
    };
    for (const g of intercessorsByStatus)
      intercessors[g.status] = g._count._all;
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
      // Publications sans église en attente de validation du Super Admin
      wallPendingIntercessors,
      requests: {
        total: Object.values(statuses).reduce((a, b) => a + b, 0),
        byStatus: statuses,
        last7Days: last7,
        last30Days: last30,
        prayedTimes,
        reportedAsAbusive: reported,
        contactRequested: withContact,
        churchesConcerned: churches.length,
        sentToIntercessors: toIntercessors,
        activePenalties,
      },
      intercessors: {
        byStatus: intercessors,
        total: Object.values(intercessors).reduce((a, b) => a + b, 0),
        activeCommitments,
        checkIns,
        reports: intercessorReports,
      },
      prayerTestimonies: {
        byStatus: testimonies, // témoignages consentis (modérés)
        total:
          Object.values(testimonies).reduce((a, b) => a + b, 0) +
          testimonyPrivate,
        privateOnly: testimonyPrivate, // sans consentement : jamais publics
        hidden: testimonyHidden,
        reports: testimonyReports,
      },
      wall: {
        byStatus: wall,
        hidden: wallHidden,
        prayers: wallPrayers,
      },
    };
  }

  /** Sanctions en cours : qui ne peut plus envoyer de demande, et jusqu'à quand (jamais de texte). */
  async penalties(page = 1, limit = 20) {
    const where = { until: { gt: new Date() } };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.prayerRequestPenalty.findMany({
        where,
        orderBy: { until: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          reason: true,
          until: true,
          createdAt: true,
          user: {
            select: { id: true, firstName: true, lastName: true, phone: true },
          },
        },
      }),
      this.prisma.prayerRequestPenalty.count({ where }),
    ]);
    return { items: rows, total, page, limit };
  }
}

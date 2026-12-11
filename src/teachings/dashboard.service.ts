import { ForbiddenException, Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { TeachingStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Tableau de bord du back-office, limité aux branches accessibles à l'utilisateur. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async get(userId: string, organizationId: string, days: number) {
    const branchIds = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (branchIds.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    const since = new Date(Date.now() - days * 86_400_000);
    const inScope = { branchId: { in: branchIds } };

    const [byStatus, listens, perDay, top, recent, branches, members] =
      await Promise.all([
        this.prisma.teaching.groupBy({
          by: ['status'],
          where: inScope,
          _count: true,
        }),
        this.prisma.listen.aggregate({
          where: { createdAt: { gte: since }, teaching: inScope },
          _count: true,
          _sum: { secondsListened: true },
        }),
        // Écoutes par jour, jours sans écoute compris
        this.prisma.$queryRaw<{ day: string; listens: number }[]>`
          SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                 COALESCE(COUNT(l.id), 0)::int AS listens
          FROM generate_series(
                 date_trunc('day', ${since}::timestamptz),
                 date_trunc('day', now()),
                 interval '1 day'
               ) AS d(day)
          LEFT JOIN listens l
            ON date_trunc('day', l.created_at) = d.day
           AND l.teaching_id IN (
             SELECT id FROM teachings WHERE branch_id = ANY(${branchIds}::uuid[])
           )
          GROUP BY d.day
          ORDER BY d.day`,
        this.prisma.listen.groupBy({
          by: ['teachingId'],
          where: { createdAt: { gte: since }, teaching: inScope },
          _count: true,
          orderBy: { _count: { teachingId: 'desc' } },
          take: 5,
        }),
        this.prisma.teaching.findMany({
          where: inScope,
          select: {
            id: true,
            title: true,
            status: true,
            updatedAt: true,
            preacher: { select: { firstName: true, lastName: true } },
            branch: { select: { name: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: 5,
        }),
        this.prisma.branch.count({
          where: { id: { in: branchIds }, isActive: true },
        }),
        this.prisma.branchRole.findMany({
          where: inScope,
          distinct: ['userId'],
          select: { userId: true },
        }),
      ]);

    const topTitles = await this.prisma.teaching.findMany({
      where: { id: { in: top.map((t) => t.teachingId) } },
      select: { id: true, title: true },
    });
    const count = (status: TeachingStatus) =>
      byStatus.find((s) => s.status === status)?._count ?? 0;

    return {
      days,
      teachings: {
        draft: count(TeachingStatus.DRAFT),
        pendingApproval: count(TeachingStatus.PENDING_APPROVAL),
        published: count(TeachingStatus.PUBLISHED),
        archived: count(TeachingStatus.ARCHIVED),
      },
      listens: {
        total: listens._count,
        secondsListened: listens._sum.secondsListened ?? 0,
        perDay,
      },
      topTeachings: top.map((t) => ({
        id: t.teachingId,
        title: topTitles.find((x) => x.id === t.teachingId)?.title ?? '',
        listens: t._count,
      })),
      recentTeachings: recent,
      activeBranches: branches,
      teamMembers: members.length,
    };
  }
}

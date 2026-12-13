import { ForbiddenException, Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { searchWords } from '../common/dto/sort-query';
import {
  EMPTY_AUDIENCE,
  EngagementMetricsService,
  teachingScope,
} from '../engagement/engagement-metrics.service';
import { Prisma, TeachingStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AudienceQueryDto } from './dto/audience-query.dto';

/**
 * Page Audience du back-office : un tableau des enseignements publiés (ou archivés)
 * avec leurs indicateurs sur la période, triable sur toutes les colonnes.
 * Le tri porte sur l'ensemble des enseignements filtrés, puis la page est découpée.
 */
@Injectable()
export class AudienceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly metrics: EngagementMetricsService,
  ) {}

  async list(userId: string, organizationId: string, query: AudienceQueryDto) {
    const accessible = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (accessible.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    let branchIds = accessible;
    if (query.branchId) {
      if (!accessible.includes(query.branchId)) {
        throw new ForbiddenException(
          "Vous n'avez pas les droits sur cette branche.",
        );
      }
      branchIds =
        query.includeDescendants === false
          ? [query.branchId]
          : (await this.access.descendantIds([query.branchId])).filter((id) =>
              accessible.includes(id),
            );
    }

    const since = new Date(Date.now() - query.days * 86_400_000);
    const where: Prisma.TeachingWhereInput = {
      branchId: { in: branchIds },
      status: { in: [TeachingStatus.PUBLISHED, TeachingStatus.ARCHIVED] },
      seriesId: query.seriesId,
      preacherId: query.preacherId,
      media: query.kind ? { kind: query.kind } : undefined,
      AND: searchWords(query.search).map((w) => ({
        title: { contains: w, mode: 'insensitive' as const },
      })),
    };
    const [teachings, perTeaching, totals] = await Promise.all([
      this.prisma.teaching.findMany({
        where,
        select: {
          id: true,
          title: true,
          status: true,
          publishedAt: true,
          episodeNumber: true,
          branch: { select: { id: true, name: true } },
          preacher: { select: { id: true, firstName: true, lastName: true } },
          series: { select: { id: true, title: true, type: true } },
          media: { select: { kind: true, durationSec: true } },
        },
      }),
      this.metrics.detailedPerTeaching(
        since,
        teachingScope.branches(branchIds),
      ),
      this.metrics.totals(since, teachingScope.branches(branchIds)),
    ]);

    const rows = teachings.map((t) => ({
      ...t,
      stats: perTeaching.get(t.id) ?? EMPTY_AUDIENCE,
    }));
    const sort = query.sort ?? 'uniqueListeners';
    const dir =
      (query.order ?? (sort === 'title' ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
    const value = (r: (typeof rows)[number]): number | string | null => {
      if (sort === 'title') return r.title.toLocaleLowerCase('fr');
      if (sort === 'publishedAt') return r.publishedAt?.getTime() ?? null;
      return r.stats[sort];
    };
    rows.sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      // Valeurs absentes toujours en fin de liste
      if (va === null && vb === null)
        return a.title.localeCompare(b.title, 'fr');
      if (va === null) return 1;
      if (vb === null) return -1;
      const cmp =
        typeof va === 'string' && typeof vb === 'string'
          ? va.localeCompare(vb, 'fr')
          : (va as number) - (vb as number);
      return cmp * dir || a.title.localeCompare(b.title, 'fr');
    });

    const start = (query.page - 1) * query.limit;
    return {
      days: query.days,
      items: rows.slice(start, start + query.limit),
      total: rows.length,
      page: query.page,
      limit: query.limit,
      /** Totaux de la période sur les branches retenues (hors équipe) */
      totals,
    };
  }
}

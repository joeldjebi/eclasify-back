import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import {
  EngagementMetricsService,
  teachingScope,
} from '../engagement/engagement-metrics.service';
import {
  EngagementMetrics,
  RankingType,
  RISING_MIN_LISTENERS,
  RISING_SMOOTHING,
  risingScore,
  TRENDING_WEIGHTS,
  trendingScore,
} from '../engagement/engagement-rules';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogService,
  visibleTeaching,
  withLanguage,
  withTheme,
} from '../teachings/catalog.service';
import { RankingsQueryDto } from './dto/social.dto';

type RankingMetrics = EngagementMetrics & {
  score: number;
  /** « En progression » : auditeurs qualifiés de la période précédente */
  previousListeners?: number;
};

type CachedRanking = {
  expiresAt: number;
  generatedAt: Date;
  rows: ({ id: string } & RankingMetrics)[];
};

/** Description des formules, renvoyée avec chaque classement (transparence pour les églises). */
const FORMULAS: Record<RankingType, string> = {
  trending: `score = auditeurs qualifiés + ${TRENDING_WEIGHTS.likes} × J'aime + ${TRENDING_WEIGHTS.openedShares} × partages ouverts (période glissante, hors équipe de l'église)`,
  most_liked: "score = J'aime reçus sur la période (hors équipe de l'église)",
  most_shared:
    "score = partages ouverts par quelqu'un d'autre que leur auteur, sur la période",
  rising: `score = (auditeurs − auditeurs de la période précédente) / (période précédente + ${RISING_SMOOTHING}), avec au moins ${RISING_MIN_LISTENERS} auditeurs qualifiés`,
};

/**
 * Classements du catalogue, calculés sur des signaux résistants au gonflement :
 * auditeurs uniques qualifiés (≥ 25 % ou ≥ 10 min, un par jour), J'aime de comptes,
 * partages ouverts par un tiers ; l'équipe de l'église qui publie est exclue.
 * Les résultats sont gardés quelques minutes en mémoire (RANKINGS_CACHE_TTL_SEC).
 */
@Injectable()
export class RankingsService {
  private readonly cache = new Map<string, CachedRanking>();
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: EngagementMetricsService,
    private readonly catalog: CatalogService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('RANKINGS_CACHE_TTL_SEC', { infer: true }) * 1000;
  }

  private filters(query: RankingsQueryDto): Prisma.TeachingWhereInput {
    return {
      AND: [
        withTheme(query.theme),
        withLanguage(query.language),
        query.organizationId || query.city
          ? {
              branch: {
                organizationId: query.organizationId,
                city: query.city
                  ? { equals: query.city.trim(), mode: 'insensitive' }
                  : undefined,
              },
            }
          : {},
      ],
    };
  }

  /** Classement brut (identifiants + indicateurs), mis en cache. */
  private async compute(query: RankingsQueryDto): Promise<CachedRanking> {
    const key = JSON.stringify([
      query.type,
      query.days,
      query.limit,
      query.theme ?? null,
      query.city?.trim().toLowerCase() ?? null,
      query.organizationId ?? null,
      query.language ?? null,
    ]);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached;

    const now = new Date();
    const windowMs = query.days * 86_400_000;
    const since = new Date(now.getTime() - windowMs);
    const current = await this.metrics.perTeaching(
      since,
      now,
      teachingScope.all(),
    );
    const previous =
      query.type === 'rising'
        ? await this.metrics.listenersPerTeaching(
            new Date(since.getTime() - windowMs),
            since,
            teachingScope.all(),
          )
        : new Map<string, number>();

    const scored = [...current.entries()]
      .map(([id, m]): { id: string } & RankingMetrics => {
        switch (query.type) {
          case 'most_liked':
            return { id, ...m, score: m.likes };
          case 'most_shared':
            return { id, ...m, score: m.openedShares };
          case 'rising': {
            const prev = previous.get(id) ?? 0;
            return {
              id,
              ...m,
              previousListeners: prev,
              score: Math.round(risingScore(m.listeners, prev) * 1000) / 1000,
            };
          }
          default:
            return { id, ...m, score: trendingScore(m) };
        }
      })
      .filter((r) => r.score > 0);

    // Seuls les enseignements visibles qui passent les filtres (thème, ville, ministère)
    const eligible = await this.prisma.teaching.findMany({
      where: {
        AND: [
          visibleTeaching(),
          { id: { in: scored.map((r) => r.id) } },
          this.filters(query),
        ],
      },
      select: { id: true, publishedAt: true },
    });
    const publishedAt = new Map(
      eligible.map((t) => [t.id, t.publishedAt?.getTime() ?? 0]),
    );
    const rows = scored
      .filter((r) => publishedAt.has(r.id))
      // Égalité : plus d'auditeurs, puis le plus récent
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.listeners - a.listeners ||
          publishedAt.get(b.id)! - publishedAt.get(a.id)! ||
          a.id.localeCompare(b.id),
      )
      .slice(0, query.limit);

    const result = {
      expiresAt: Date.now() + this.ttlMs,
      generatedAt: now,
      rows,
    };
    if (this.ttlMs > 0) {
      this.cache.set(key, result);
      // Purge des entrées expirées pour borner la mémoire
      if (this.cache.size > 500) {
        for (const [k, v] of this.cache) {
          if (v.expiresAt <= Date.now()) this.cache.delete(k);
        }
      }
    }
    return result;
  }

  async rankings(query: RankingsQueryDto, viewerId?: string) {
    const { rows, generatedAt } = await this.compute(query);
    const teachings = await this.catalog.presentVisibleByIds(
      rows.map((r) => r.id),
      viewerId,
    );
    const items = rows
      .flatMap(({ id, ...metrics }) => {
        const teaching = teachings.get(id);
        return teaching ? [{ teaching, metrics }] : [];
      })
      .map(({ teaching, metrics }, index) => ({
        ...teaching,
        rank: index + 1,
        metrics,
      }));
    return {
      type: query.type,
      days: query.days,
      formula: FORMULAS[query.type],
      generatedAt,
      items,
    };
  }
}

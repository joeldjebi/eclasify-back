import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EngagementMetrics } from './engagement-rules';
import { notStaffOf } from './staff-sql';

/**
 * Filtre SQL sur les enseignements (alias `t`) : tout le catalogue,
 * certaines branches ou certains enseignements.
 */
export const teachingScope = {
  all: () => Prisma.sql`TRUE`,
  branches: (ids: string[]) => Prisma.sql`t.branch_id = ANY(${ids}::uuid[])`,
  teachings: (ids: string[]) => Prisma.sql`t.id = ANY(${ids}::uuid[])`,
};

export type EngagementTotals = {
  /** Écoutes qualifiées (une par auditeur, enseignement et jour) */
  qualifiedListens: number;
  /** Auditeurs uniques qualifiés, tous enseignements confondus */
  uniqueListeners: number;
  likes: number;
  /** Liens de partage créés */
  shares: number;
  /** Liens ouverts au moins une fois par quelqu'un d'autre que leur auteur */
  openedShares: number;
  /** Commentaires et réponses des fidèles (hors supprimés) */
  comments: number;
  /** Fidèles connectés ayant commencé un enseignement sur la période */
  startedPlays: number;
  /** … et l'ayant terminé */
  completedPlays: number;
  /** completedPlays / startedPlays, entre 0 et 1 ; null sans écoute */
  completionRate: number | null;
};

/** Audience d'un enseignement sur une période (page Audience du back-office). */
export type TeachingAudience = {
  /** Écoutes brutes (lectures lancées) et secondes écoutées */
  listens: number;
  secondsListened: number;
  qualifiedListens: number;
  uniqueListeners: number;
  likes: number;
  shares: number;
  openedShares: number;
  comments: number;
  startedPlays: number;
  completedPlays: number;
  completionRate: number | null;
};

export const EMPTY_AUDIENCE: TeachingAudience = {
  listens: 0,
  secondsListened: 0,
  qualifiedListens: 0,
  uniqueListeners: 0,
  likes: 0,
  shares: 0,
  openedShares: 0,
  comments: 0,
  startedPlays: 0,
  completedPlays: 0,
  completionRate: null,
};

const staffFree = (column: string) =>
  notStaffOf(Prisma.raw(column), Prisma.raw('tb.organization_id'));

/**
 * Indicateurs d'engagement calculés en SQL. Les actions de l'équipe (tout rôle de branche)
 * de l'église qui publie sont toujours exclues, ainsi que les partages ouverts par leur auteur.
 */
@Injectable()
export class EngagementMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Indicateurs par enseignement sur [since, until[ (seuls les enseignements ayant une activité). */
  async perTeaching(
    since: Date,
    until: Date,
    scope: Prisma.Sql,
  ): Promise<Map<string, EngagementMetrics>> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        listeners: number;
        likes: number;
        opened_shares: number;
      }[]
    >`
      WITH listeners AS (
        SELECT ql.teaching_id, COUNT(DISTINCT ql.listener_key)::int AS n
        FROM qualified_listens ql
        JOIN teachings t ON t.id = ql.teaching_id
        JOIN branches tb ON tb.id = t.branch_id
        WHERE ql.created_at >= ${since} AND ql.created_at < ${until}
          AND ${scope} AND ${staffFree('ql.user_id')}
        GROUP BY ql.teaching_id
      ),
      liked AS (
        SELECT lk.teaching_id, COUNT(*)::int AS n
        FROM likes lk
        JOIN teachings t ON t.id = lk.teaching_id
        JOIN branches tb ON tb.id = t.branch_id
        WHERE lk.created_at >= ${since} AND lk.created_at < ${until}
          AND ${scope} AND ${staffFree('lk.user_id')}
        GROUP BY lk.teaching_id
      ),
      opened AS (
        SELECT s.teaching_id, COUNT(*)::int AS n
        FROM shares s
        JOIN teachings t ON t.id = s.teaching_id
        JOIN branches tb ON tb.id = t.branch_id
        WHERE ${scope} AND ${staffFree('s.user_id')}
          AND EXISTS (
            SELECT 1 FROM share_opens o
            WHERE o.share_id = s.id AND NOT o.self_open
              AND o.created_at >= ${since} AND o.created_at < ${until}
              AND ${staffFree('o.user_id')}
          )
        GROUP BY s.teaching_id
      ),
      ids AS (
        SELECT teaching_id FROM listeners
        UNION SELECT teaching_id FROM liked
        UNION SELECT teaching_id FROM opened
      )
      SELECT ids.teaching_id::text AS id,
             COALESCE(l.n, 0) AS listeners,
             COALESCE(k.n, 0) AS likes,
             COALESCE(o.n, 0) AS opened_shares
      FROM ids
      LEFT JOIN listeners l ON l.teaching_id = ids.teaching_id
      LEFT JOIN liked k ON k.teaching_id = ids.teaching_id
      LEFT JOIN opened o ON o.teaching_id = ids.teaching_id`;
    return new Map(
      rows.map((r) => [
        r.id,
        {
          listeners: r.listeners,
          likes: r.likes,
          openedShares: r.opened_shares,
        },
      ]),
    );
  }

  /**
   * Indicateurs détaillés par enseignement sur [since, maintenant] (page Audience du back-office),
   * hors équipe de l'église ; seuls les enseignements ayant une activité sont renvoyés.
   */
  async detailedPerTeaching(
    since: Date,
    scope: Prisma.Sql,
  ): Promise<Map<string, TeachingAudience>> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        listens: number;
        seconds: number;
        qualified: number;
        listeners: number;
        likes: number;
        shares: number;
        opened: number;
        comments: number;
        started: number;
        completed: number;
      }[]
    >`
      WITH raw AS (
        SELECT l.teaching_id, COUNT(*)::int AS listens,
               COALESCE(SUM(l.seconds_listened), 0)::int AS seconds
        FROM listens l JOIN teachings t ON t.id = l.teaching_id
        WHERE l.created_at >= ${since} AND ${scope}
        GROUP BY l.teaching_id
      ),
      qualified AS (
        SELECT ql.teaching_id, COUNT(*)::int AS qualified,
               COUNT(DISTINCT ql.listener_key)::int AS listeners
        FROM qualified_listens ql
        JOIN teachings t ON t.id = ql.teaching_id JOIN branches tb ON tb.id = t.branch_id
        WHERE ql.created_at >= ${since} AND ${scope} AND ${staffFree('ql.user_id')}
        GROUP BY ql.teaching_id
      ),
      liked AS (
        SELECT lk.teaching_id, COUNT(*)::int AS n
        FROM likes lk
        JOIN teachings t ON t.id = lk.teaching_id JOIN branches tb ON tb.id = t.branch_id
        WHERE lk.created_at >= ${since} AND ${scope} AND ${staffFree('lk.user_id')}
        GROUP BY lk.teaching_id
      ),
      shared AS (
        SELECT s.teaching_id,
               COUNT(*) FILTER (WHERE s.created_at >= ${since})::int AS shares,
               COUNT(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM share_opens o
                 WHERE o.share_id = s.id AND NOT o.self_open AND o.created_at >= ${since}
                   AND ${staffFree('o.user_id')}))::int AS opened
        FROM shares s
        JOIN teachings t ON t.id = s.teaching_id JOIN branches tb ON tb.id = t.branch_id
        WHERE ${scope} AND ${staffFree('s.user_id')}
        GROUP BY s.teaching_id
      ),
      commented AS (
        SELECT c.teaching_id, COUNT(*)::int AS n
        FROM comments c
        JOIN teachings t ON t.id = c.teaching_id JOIN branches tb ON tb.id = t.branch_id
        WHERE c.created_at >= ${since} AND c.status <> 'DELETED' AND ${scope}
          AND ${staffFree('c.user_id')}
        GROUP BY c.teaching_id
      ),
      played AS (
        SELECT pp.teaching_id, COUNT(*)::int AS started,
               COUNT(*) FILTER (WHERE pp.completed)::int AS completed
        FROM playback_progress pp
        JOIN teachings t ON t.id = pp.teaching_id JOIN branches tb ON tb.id = t.branch_id
        WHERE pp.updated_at >= ${since} AND ${scope} AND ${staffFree('pp.user_id')}
        GROUP BY pp.teaching_id
      ),
      ids AS (
        SELECT teaching_id FROM raw UNION SELECT teaching_id FROM qualified
        UNION SELECT teaching_id FROM liked UNION SELECT teaching_id FROM shared
        UNION SELECT teaching_id FROM commented UNION SELECT teaching_id FROM played
      )
      SELECT ids.teaching_id::text AS id,
             COALESCE(r.listens, 0) AS listens, COALESCE(r.seconds, 0) AS seconds,
             COALESCE(q.qualified, 0) AS qualified, COALESCE(q.listeners, 0) AS listeners,
             COALESCE(k.n, 0) AS likes, COALESCE(s.shares, 0) AS shares,
             COALESCE(s.opened, 0) AS opened, COALESCE(c.n, 0) AS comments,
             COALESCE(p.started, 0) AS started, COALESCE(p.completed, 0) AS completed
      FROM ids
      LEFT JOIN raw r ON r.teaching_id = ids.teaching_id
      LEFT JOIN qualified q ON q.teaching_id = ids.teaching_id
      LEFT JOIN liked k ON k.teaching_id = ids.teaching_id
      LEFT JOIN shared s ON s.teaching_id = ids.teaching_id
      LEFT JOIN commented c ON c.teaching_id = ids.teaching_id
      LEFT JOIN played p ON p.teaching_id = ids.teaching_id`;
    return new Map(
      rows.map((r) => [
        r.id,
        {
          listens: r.listens,
          secondsListened: r.seconds,
          qualifiedListens: r.qualified,
          uniqueListeners: r.listeners,
          likes: r.likes,
          shares: r.shares,
          openedShares: r.opened,
          comments: r.comments,
          startedPlays: r.started,
          completedPlays: r.completed,
          completionRate:
            r.started > 0
              ? Math.round((r.completed / r.started) * 1000) / 1000
              : null,
        },
      ]),
    );
  }

  /** Auditeurs uniques qualifiés par enseignement sur [since, until[ (pour « En progression »). */
  async listenersPerTeaching(
    since: Date,
    until: Date,
    scope: Prisma.Sql,
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT ql.teaching_id::text AS id, COUNT(DISTINCT ql.listener_key)::int AS n
      FROM qualified_listens ql
      JOIN teachings t ON t.id = ql.teaching_id
      JOIN branches tb ON tb.id = t.branch_id
      WHERE ql.created_at >= ${since} AND ql.created_at < ${until}
        AND ${scope} AND ${staffFree('ql.user_id')}
      GROUP BY ql.teaching_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  /** Totaux sur [since, maintenant] pour le tableau de bord d'une église. */
  async totals(since: Date, scope: Prisma.Sql): Promise<EngagementTotals> {
    const [row] = await this.prisma.$queryRaw<
      {
        qualified_listens: number;
        unique_listeners: number;
        likes: number;
        shares: number;
        opened_shares: number;
        comments: number;
        started: number;
        completed: number;
      }[]
    >`
      SELECT
        (SELECT COUNT(*)::int FROM qualified_listens ql
           JOIN teachings t ON t.id = ql.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE ql.created_at >= ${since} AND ${scope} AND ${staffFree('ql.user_id')}
        ) AS qualified_listens,
        (SELECT COUNT(DISTINCT ql.listener_key)::int FROM qualified_listens ql
           JOIN teachings t ON t.id = ql.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE ql.created_at >= ${since} AND ${scope} AND ${staffFree('ql.user_id')}
        ) AS unique_listeners,
        (SELECT COUNT(*)::int FROM likes lk
           JOIN teachings t ON t.id = lk.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE lk.created_at >= ${since} AND ${scope} AND ${staffFree('lk.user_id')}
        ) AS likes,
        (SELECT COUNT(*)::int FROM shares s
           JOIN teachings t ON t.id = s.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE s.created_at >= ${since} AND ${scope} AND ${staffFree('s.user_id')}
        ) AS shares,
        (SELECT COUNT(*)::int FROM shares s
           JOIN teachings t ON t.id = s.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE ${scope} AND ${staffFree('s.user_id')}
             AND EXISTS (
               SELECT 1 FROM share_opens o
               WHERE o.share_id = s.id AND NOT o.self_open AND o.created_at >= ${since}
                 AND ${staffFree('o.user_id')})
        ) AS opened_shares,
        (SELECT COUNT(*)::int FROM comments c
           JOIN teachings t ON t.id = c.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE c.created_at >= ${since} AND c.status <> 'DELETED' AND ${scope} AND ${staffFree('c.user_id')}
        ) AS comments,
        (SELECT COUNT(*)::int FROM playback_progress pp
           JOIN teachings t ON t.id = pp.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE pp.updated_at >= ${since} AND ${scope} AND ${staffFree('pp.user_id')}
        ) AS started,
        (SELECT COUNT(*)::int FROM playback_progress pp
           JOIN teachings t ON t.id = pp.teaching_id JOIN branches tb ON tb.id = t.branch_id
           WHERE pp.updated_at >= ${since} AND pp.completed AND ${scope} AND ${staffFree('pp.user_id')}
        ) AS completed`;
    return {
      qualifiedListens: row.qualified_listens,
      uniqueListeners: row.unique_listeners,
      likes: row.likes,
      shares: row.shares,
      openedShares: row.opened_shares,
      comments: row.comments,
      startedPlays: row.started,
      completedPlays: row.completed,
      completionRate:
        row.started > 0
          ? Math.round((row.completed / row.started) * 1000) / 1000
          : null,
    };
  }
}

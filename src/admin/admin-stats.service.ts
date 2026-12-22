import { Injectable } from '@nestjs/common';
import {
  BranchRoleType,
  CommentStatus,
  MediaKind,
  MediaStatus,
  OrganizationKind,
  Prisma,
  TeachingStatus,
  UserStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { presentOrganizationLogo } from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const DAY_MS = 86_400_000;

/** « AAAA-MM-JJ » (UTC, qui est aussi l'heure d'Abidjan). */
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const notDeleted: Prisma.UserWhereInput = {
  status: { not: UserStatus.DELETED },
};

/** Commentaires signalés en attente de traitement (signalement non résolu, commentaire non supprimé). */
export const reportedCommentsWhere: Prisma.CommentWhereInput = {
  status: { not: CommentStatus.DELETED },
  reports: { some: { resolvedAt: null } },
};

/**
 * Tableau de bord global du Super Admin : chiffres de la plateforme, évolution par jour,
 * meilleurs ministères et enseignements de la période, répartition par pays et par ville,
 * éléments en attente.
 */
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Éléments à traiter (badge du menu et cartes « À traiter »). */
  async pending() {
    const [
      byStatus,
      documents,
      reportedComments,
      failedMedia,
      pendingLives,
      reportedTeachings,
    ] = await Promise.all([
      this.prisma.organization.groupBy({
        by: ['verificationStatus'],
        where: { kind: OrganizationKind.CHURCH },
        _count: { _all: true },
      }),
      this.prisma.organizationDocument.count({
        where: { status: 'PENDING' },
      }),
      this.prisma.comment.count({ where: reportedCommentsWhere }),
      this.prisma.mediaFile.count({ where: { status: MediaStatus.FAILED } }),
      this.prisma.liveStream.count({ where: { reviewStatus: 'PENDING' } }),
      // Enseignements signalés par des fidèles et encore visibles
      this.prisma.teaching.count({
        where: { reports: { some: {} }, hiddenByAdmin: false },
      }),
    ]);
    const organizationsByStatus: Record<VerificationStatus, number> = {
      PENDING: 0,
      VERIFIED: 0,
      REJECTED: 0,
      SUSPENDED: 0,
    };
    for (const g of byStatus) {
      organizationsByStatus[g.verificationStatus] = g._count._all;
    }
    return {
      /** Ministères à vérifier */
      organizations: organizationsByStatus.PENDING,
      organizationsByStatus,
      /** Pièces justificatives en attente d'examen */
      documents,
      reportedComments,
      failedMedia,
      /** Lives d'églises non autorisées en attente de validation */
      pendingLives,
      /** Enseignements signalés par des fidèles, pas encore masqués */
      reportedTeachings,
    };
  }

  async stats(days: number) {
    const today = new Date(isoDay(new Date()));
    const from = new Date(today.getTime() - (days - 1) * DAY_MS);
    const fromDay = isoDay(from);
    const toDay = isoDay(today);

    const [
      totals,
      period,
      series,
      topOrganizations,
      topTeachings,
      byCountry,
      byCity,
      pending,
    ] = await Promise.all([
      this.totals(),
      this.period(from),
      this.series(fromDay, toDay),
      this.topOrganizations(fromDay),
      this.topTeachings(fromDay),
      this.byCountry(fromDay),
      this.byCity(fromDay),
      this.pending(),
    ]);
    return {
      days,
      from: fromDay,
      to: toDay,
      generatedAt: new Date(),
      totals,
      period,
      series,
      topOrganizations,
      topTeachings,
      byCountry,
      byCity,
      pending,
    };
  }

  /** Chiffres cumulés depuis le lancement. */
  private async totals() {
    const published = (kind: MediaKind) =>
      this.prisma.teaching.count({
        where: { status: TeachingStatus.PUBLISHED, media: { kind } },
      });
    const [
      users,
      believers,
      preachers,
      staff,
      superAdmins,
      suspended,
      orgGroups,
      branches,
      audio,
      video,
      hiddenTeachings,
      series,
      listening,
      qualifiedListens,
      likes,
      openedShares,
      comments,
    ] = await Promise.all([
      this.prisma.user.count({ where: notDeleted }),
      this.prisma.user.count({
        where: {
          ...notDeleted,
          isSuperAdmin: false,
          branchRoles: { none: {} },
        },
      }),
      this.prisma.user.count({
        where: {
          ...notDeleted,
          OR: [
            { branchRoles: { some: { role: BranchRoleType.PREACHER } } },
            { teachingsPreached: { some: {} } },
          ],
        },
      }),
      this.prisma.user.count({
        where: { ...notDeleted, branchRoles: { some: {} } },
      }),
      this.prisma.user.count({ where: { ...notDeleted, isSuperAdmin: true } }),
      this.prisma.user.count({ where: { status: UserStatus.SUSPENDED } }),
      // Les chaînes de serviteurs ne comptent pas comme des églises
      this.prisma.organization.groupBy({
        by: ['verificationStatus'],
        where: { kind: OrganizationKind.CHURCH },
        _count: { _all: true },
      }),
      this.prisma.branch.count({
        where: {
          isActive: true,
          organization: { kind: OrganizationKind.CHURCH },
        },
      }),
      published(MediaKind.AUDIO),
      published(MediaKind.VIDEO),
      this.prisma.teaching.count({ where: { hiddenByAdmin: true } }),
      this.prisma.series.count(),
      // Temps d'écoute : position atteinte (durée complète pour une écoute terminée)
      this.prisma.$queryRaw<{ seconds: bigint | null }[]>`
        SELECT SUM(CASE WHEN pp.completed THEN COALESCE(pp.duration_sec, pp.position_sec)
                        ELSE LEAST(pp.position_sec, COALESCE(pp.duration_sec, pp.position_sec)) END)::bigint AS seconds
        FROM playback_progress pp`,
      this.prisma.qualifiedListen.count(),
      this.prisma.like.count(),
      this.prisma.shareOpen.count({ where: { selfOpen: false } }),
      this.prisma.comment.count({
        where: { status: { not: CommentStatus.DELETED } },
      }),
    ]);
    const organizations = {
      total: 0,
      PENDING: 0,
      VERIFIED: 0,
      REJECTED: 0,
      SUSPENDED: 0,
    };
    for (const g of orgGroups) {
      organizations[g.verificationStatus] = g._count._all;
      organizations.total += g._count._all;
    }
    const seconds = Number(listening[0]?.seconds ?? 0);
    return {
      users,
      believers,
      preachers,
      staff,
      superAdmins,
      suspendedUsers: suspended,
      organizations,
      branches,
      teachings: {
        audio,
        video,
        total: audio + video,
        hidden: hiddenTeachings,
      },
      series,
      listeningHours: Math.round((seconds / 3600) * 10) / 10,
      qualifiedListens,
      likes,
      openedShares,
      comments,
    };
  }

  /** Chiffres de la période. */
  private async period(from: Date) {
    const since = { gte: from };
    const [
      newUsers,
      newOrganizations,
      newTeachings,
      qualifiedListens,
      likes,
      openedShares,
      comments,
    ] = await Promise.all([
      this.prisma.user.count({ where: { createdAt: since } }),
      this.prisma.organization.count({
        where: { createdAt: since, kind: OrganizationKind.CHURCH },
      }),
      this.prisma.teaching.count({
        where: { status: TeachingStatus.PUBLISHED, publishedAt: since },
      }),
      this.prisma.qualifiedListen.count({ where: { day: since } }),
      this.prisma.like.count({ where: { createdAt: since } }),
      this.prisma.shareOpen.count({
        where: { selfOpen: false, createdAt: since },
      }),
      this.prisma.comment.count({
        where: { status: { not: CommentStatus.DELETED }, createdAt: since },
      }),
    ]);
    return {
      newUsers,
      newOrganizations,
      newTeachings,
      qualifiedListens,
      likes,
      openedShares,
      comments,
    };
  }

  /** Une ligne par jour de la période (jours sans activité compris). */
  private series(fromDay: string, toDay: string) {
    return this.prisma.$queryRaw<
      {
        day: string;
        newUsers: number;
        qualifiedListens: number;
        newTeachings: number;
      }[]
    >`
      WITH days AS (
        SELECT generate_series(${fromDay}::date, ${toDay}::date, interval '1 day')::date AS day
      ),
      nu AS (
        SELECT u.created_at::date AS day, COUNT(*)::int AS n FROM users u
        WHERE u.created_at >= ${fromDay}::date GROUP BY 1
      ),
      ql AS (
        SELECT q.day, COUNT(*)::int AS n FROM qualified_listens q
        WHERE q.day >= ${fromDay}::date GROUP BY 1
      ),
      nt AS (
        SELECT t.published_at::date AS day, COUNT(*)::int AS n FROM teachings t
        WHERE t.status = 'PUBLISHED' AND t.published_at >= ${fromDay}::date GROUP BY 1
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
             COALESCE(nu.n, 0) AS "newUsers",
             COALESCE(ql.n, 0) AS "qualifiedListens",
             COALESCE(nt.n, 0) AS "newTeachings"
      FROM days d
      LEFT JOIN nu ON nu.day = d.day
      LEFT JOIN ql ON ql.day = d.day
      LEFT JOIN nt ON nt.day = d.day
      ORDER BY d.day`;
  }

  /** Ministères les plus écoutés de la période (écoutes qualifiées). */
  private async topOrganizations(fromDay: string) {
    const rows = await this.prisma.$queryRaw<
      { id: string; listens: number; likes: number }[]
    >`
      WITH l AS (
        SELECT b.organization_id AS id, COUNT(*)::int AS n
        FROM qualified_listens q
        JOIN teachings t ON t.id = q.teaching_id
        JOIN branches b ON b.id = t.branch_id
        JOIN organizations o ON o.id = b.organization_id AND o.kind = 'CHURCH'
        WHERE q.day >= ${fromDay}::date
        GROUP BY 1
      ),
      k AS (
        SELECT b.organization_id AS id, COUNT(*)::int AS n
        FROM likes lk
        JOIN teachings t ON t.id = lk.teaching_id
        JOIN branches b ON b.id = t.branch_id
        JOIN organizations o ON o.id = b.organization_id AND o.kind = 'CHURCH'
        WHERE lk.created_at >= ${fromDay}::date
        GROUP BY 1
      )
      SELECT COALESCE(l.id, k.id)::text AS id,
             COALESCE(l.n, 0) AS listens, COALESCE(k.n, 0) AS likes
      FROM l FULL OUTER JOIN k ON k.id = l.id
      ORDER BY listens DESC, likes DESC
      LIMIT 5`;
    const orgs = await this.prisma.organization.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      select: {
        id: true,
        name: true,
        acronym: true,
        logoUrl: true,
        verificationStatus: true,
        logo: { select: { originalPath: true } },
        country: { select: { iso2: true, name: true } },
      },
    });
    const byId = new Map(orgs.map((o) => [o.id, o]));
    return Promise.all(
      rows
        .filter((r) => byId.has(r.id))
        .map(async (r) => ({
          ...(await presentOrganizationLogo(this.storage, byId.get(r.id)!)),
          listens: r.listens,
          likes: r.likes,
        })),
    );
  }

  /** Enseignements les plus écoutés de la période. */
  private async topTeachings(fromDay: string) {
    const rows = await this.prisma.$queryRaw<
      { id: string; listens: number; likes: number }[]
    >`
      WITH l AS (
        SELECT q.teaching_id AS id, COUNT(*)::int AS n FROM qualified_listens q
        WHERE q.day >= ${fromDay}::date GROUP BY 1
      ),
      k AS (
        SELECT lk.teaching_id AS id, COUNT(*)::int AS n FROM likes lk
        WHERE lk.created_at >= ${fromDay}::date GROUP BY 1
      )
      SELECT COALESCE(l.id, k.id)::text AS id,
             COALESCE(l.n, 0) AS listens, COALESCE(k.n, 0) AS likes
      FROM l FULL OUTER JOIN k ON k.id = l.id
      ORDER BY listens DESC, likes DESC
      LIMIT 10`;
    const teachings = await this.prisma.teaching.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      select: {
        id: true,
        title: true,
        hiddenByAdmin: true,
        youtubeVideoId: true,
        media: { select: { kind: true } },
        preacher: { select: { id: true, firstName: true, lastName: true } },
        branch: {
          select: {
            organization: { select: { id: true, name: true, acronym: true } },
          },
        },
      },
    });
    const byId = new Map(teachings.map((t) => [t.id, t]));
    return rows.flatMap((r) => {
      const t = byId.get(r.id);
      if (!t) return [];
      return [
        {
          id: t.id,
          title: t.title,
          hiddenByAdmin: t.hiddenByAdmin,
          mediaKind: t.youtubeVideoId ? 'VIDEO' : (t.media?.kind ?? 'AUDIO'),
          preacher: t.preacher,
          organization: t.branch.organization,
          listens: r.listens,
          likes: r.likes,
        },
      ];
    });
  }

  /** Répartition par pays : comptes, ministères, écoutes de la période (par pays du ministère). */
  private byCountry(fromDay: string) {
    return this.prisma.$queryRaw<
      {
        iso2: string;
        name: string;
        flag: string | null;
        users: number;
        organizations: number;
        listens: number;
      }[]
    >`
      SELECT * FROM (
        SELECT c.iso2, c.name, c.flag,
          (SELECT COUNT(*)::int FROM users u
            WHERE u.country_id = c.id AND u.status <> 'DELETED') AS users,
          (SELECT COUNT(*)::int FROM organizations o WHERE o.country_id = c.id AND o.kind = 'CHURCH') AS organizations,
          (SELECT COUNT(*)::int FROM qualified_listens q
            JOIN teachings t ON t.id = q.teaching_id
            JOIN branches b ON b.id = t.branch_id
            JOIN organizations o ON o.id = b.organization_id
            WHERE o.country_id = c.id AND q.day >= ${fromDay}::date) AS listens
        FROM countries c
      ) x
      WHERE x.users > 0 OR x.organizations > 0 OR x.listens > 0
      ORDER BY x.users DESC, x.organizations DESC, x.name`;
  }

  /** Villes des branches : nombre de branches et écoutes de la période. */
  private byCity(fromDay: string) {
    return this.prisma.$queryRaw<
      { city: string; branches: number; listens: number }[]
    >`
      SELECT INITCAP(LOWER(TRIM(b.city))) AS city,
             COUNT(DISTINCT b.id)::int AS branches,
             COALESCE(SUM(l.n), 0)::int AS listens
      FROM branches b
      LEFT JOIN (
        SELECT t.branch_id, COUNT(*)::int AS n FROM qualified_listens q
        JOIN teachings t ON t.id = q.teaching_id
        WHERE q.day >= ${fromDay}::date
        GROUP BY t.branch_id
      ) l ON l.branch_id = b.id
      WHERE b.is_active AND b.city IS NOT NULL AND TRIM(b.city) <> ''
      GROUP BY 1
      ORDER BY listens DESC, branches DESC, city
      LIMIT 12`;
  }
}

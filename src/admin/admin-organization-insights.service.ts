import { Injectable } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import { notStaffOf } from '../engagement/staff-sql';
import {
  BranchRoleType,
  PaymentStatus,
  Prisma,
  WithdrawalStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FEE_BY_MINISTRY,
  FEE_BY_PAYER,
  PAID_PAYMENT,
  PAYMENT_TOTAL,
} from './finance-sql';
import { TRANSACTION_TYPES } from './dto/finance.dto';
import { StorageService } from '../storage/storage.service';
import { coverImageSelect, resolveCover } from '../teachings/cover';
import { displayName, preacherSelect } from '../users/preacher';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import {
  AdminOrgPaymentsQueryDto,
  AdminOrgPreachersQueryDto,
  AdminOrgSeriesQueryDto,
  AdminOrgTeamQueryDto,
} from './dto/admin.dto';

/** Fenêtre des indicateurs « récents » et de la courbe d'évolution. */
const RECENT_DAYS = 30;

/** Condition : l'utilisateur `column` n'est pas de l'équipe du ministère de la branche `tb`. */
const staffFree = (column: string) =>
  notStaffOf(Prisma.raw(column), Prisma.raw('tb.organization_id'));

/** Recherche dans le nom, le téléphone ou l'e-mail d'un compte. */
function userSearch(search?: string): Prisma.UserWhereInput[] {
  return searchWords(search).map((w) => ({
    OR: [
      { firstName: { contains: w, mode: 'insensitive' as const } },
      { lastName: { contains: w, mode: 'insensitive' as const } },
      { phone: { contains: w } },
      { email: { contains: w, mode: 'insensitive' as const } },
    ],
  }));
}

/** Nom affiché d'un compte (« Sans nom » si le profil est vide). */
const personName = (u: { firstName: string | null; lastName: string | null }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || 'Sans nom';

const memberSelect = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
  status: true,
  preacherTitle: true,
  createdAt: true,
  ...userAvatarSelect,
} satisfies Prisma.UserSelect;

/**
 * Super Admin : fiche complète d'un ministère (indicateurs, branches, équipe, pasteurs,
 * séries, semences). Les indicateurs d'engagement excluent toujours l'équipe de l'église,
 * comme le tableau de bord et les compteurs publics.
 */
@Injectable()
export class AdminOrganizationInsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 404 si le ministère n'existe pas ; renvoie la devise de son pays. */
  private async organization(id: string) {
    return this.prisma.organization.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        country: {
          select: {
            currencyCode: true,
            currencySymbol: true,
            currencyDecimals: true,
          },
        },
      },
    });
  }

  /**
   * Indicateurs clés (depuis toujours et sur 30 jours), répartition des enseignements,
   * équipe, abonnés, semences, modération, évolution par jour sur 30 jours, meilleurs
   * enseignements et dernières publications.
   */
  async overview(id: string) {
    const org = await this.organization(id);
    const orgId = Prisma.sql`${id}::uuid`;
    const since = new Date(Date.now() - RECENT_DAYS * 86_400_000);
    const fromDay = new Date(Date.now() - (RECENT_DAYS - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const toDay = new Date().toISOString().slice(0, 10);
    /** Jointure enseignement → branche du ministère, pour une table d'engagement `x` */
    const ofOrg = (alias: string) => Prisma.sql`
      JOIN teachings t ON t.id = ${Prisma.raw(alias)}.teaching_id
      JOIN branches tb ON tb.id = t.branch_id AND tb.organization_id = ${orgId}`;

    const [teachings, engagement, structure, seeds, series, top, recent] =
      await Promise.all([
        this.prisma.$queryRaw<
          {
            total: number;
            published: number;
            scheduled: number;
            pendingApproval: number;
            drafts: number;
            archived: number;
            hidden: number;
            audio: number;
            video: number;
            publishedRecent: number;
            publishedSeconds: number;
            lastPublishedAt: Date | null;
          }[]
        >`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now())::int AS published,
            COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at > now())::int AS scheduled,
            COUNT(*) FILTER (WHERE t.status = 'PENDING_APPROVAL')::int AS "pendingApproval",
            COUNT(*) FILTER (WHERE t.status = 'DRAFT')::int AS drafts,
            COUNT(*) FILTER (WHERE t.status = 'ARCHIVED')::int AS archived,
            COUNT(*) FILTER (WHERE t.hidden_by_admin)::int AS hidden,
            COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now() AND m.kind = 'AUDIO')::int AS audio,
            COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now() AND m.kind = 'VIDEO')::int AS video,
            COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now() AND t.published_at >= ${since})::int AS "publishedRecent",
            COALESCE(SUM(m.duration_sec) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now()), 0)::int AS "publishedSeconds",
            MAX(t.published_at) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now()) AS "lastPublishedAt"
          FROM teachings t
          JOIN branches tb ON tb.id = t.branch_id AND tb.organization_id = ${orgId}
          LEFT JOIN media_files m ON m.id = t.media_id`,
        this.prisma.$queryRaw<
          {
            listens: number;
            listensRecent: number;
            listeners: number;
            likes: number;
            likesRecent: number;
            shares: number;
            sharesRecent: number;
            downloads: number;
            downloadsRecent: number;
            comments: number;
            commentsRecent: number;
            reportedComments: number;
            hiddenComments: number;
            pendingReports: number;
          }[]
        >`
          SELECT
            (SELECT COUNT(*)::int FROM qualified_listens ql ${ofOrg('ql')} WHERE ${staffFree('ql.user_id')}) AS listens,
            (SELECT COUNT(*)::int FROM qualified_listens ql ${ofOrg('ql')} WHERE ql.created_at >= ${since} AND ${staffFree('ql.user_id')}) AS "listensRecent",
            (SELECT COUNT(DISTINCT ql.listener_key)::int FROM qualified_listens ql ${ofOrg('ql')} WHERE ${staffFree('ql.user_id')}) AS listeners,
            (SELECT COUNT(*)::int FROM likes lk ${ofOrg('lk')} WHERE ${staffFree('lk.user_id')}) AS likes,
            (SELECT COUNT(*)::int FROM likes lk ${ofOrg('lk')} WHERE lk.created_at >= ${since} AND ${staffFree('lk.user_id')}) AS "likesRecent",
            (SELECT COUNT(*)::int FROM shares s ${ofOrg('s')} WHERE ${staffFree('s.user_id')}) AS shares,
            (SELECT COUNT(*)::int FROM shares s ${ofOrg('s')} WHERE s.created_at >= ${since} AND ${staffFree('s.user_id')}) AS "sharesRecent",
            (SELECT COUNT(*)::int FROM teaching_downloads d ${ofOrg('d')} WHERE ${staffFree('d.user_id')}) AS downloads,
            (SELECT COUNT(*)::int FROM teaching_downloads d ${ofOrg('d')} WHERE d.created_at >= ${since} AND ${staffFree('d.user_id')}) AS "downloadsRecent",
            (SELECT COUNT(*)::int FROM comments c ${ofOrg('c')} WHERE c.status <> 'DELETED' AND ${staffFree('c.user_id')}) AS comments,
            (SELECT COUNT(*)::int FROM comments c ${ofOrg('c')} WHERE c.status <> 'DELETED' AND c.created_at >= ${since} AND ${staffFree('c.user_id')}) AS "commentsRecent",
            (SELECT COUNT(*)::int FROM comments c ${ofOrg('c')} WHERE c.status <> 'DELETED'
               AND EXISTS (SELECT 1 FROM comment_reports cr WHERE cr.comment_id = c.id AND cr.resolved_at IS NULL)) AS "reportedComments",
            (SELECT COUNT(*)::int FROM comments c ${ofOrg('c')} WHERE c.status = 'HIDDEN') AS "hiddenComments",
            (SELECT COUNT(*)::int FROM comment_reports cr JOIN comments c ON c.id = cr.comment_id ${ofOrg('c')}
               WHERE cr.resolved_at IS NULL AND c.status <> 'DELETED') AS "pendingReports"`,
        this.prisma.$queryRaw<
          {
            branches: number;
            activeBranches: number;
            series: number;
            members: number;
            admins: number;
            preachers: number;
            followers: number;
            followersRecent: number;
            organizationFollowers: number;
            branchFollows: number;
          }[]
        >`
          SELECT
            (SELECT COUNT(*)::int FROM branches b WHERE b.organization_id = ${orgId}) AS branches,
            (SELECT COUNT(*)::int FROM branches b WHERE b.organization_id = ${orgId} AND b.is_active) AS "activeBranches",
            (SELECT COUNT(*)::int FROM series s JOIN branches b ON b.id = s.branch_id WHERE b.organization_id = ${orgId}) AS series,
            (SELECT COUNT(DISTINCT br.user_id)::int FROM branch_roles br JOIN branches b ON b.id = br.branch_id WHERE b.organization_id = ${orgId}) AS members,
            (SELECT COUNT(DISTINCT br.user_id)::int FROM branch_roles br JOIN branches b ON b.id = br.branch_id
               WHERE b.organization_id = ${orgId} AND br.role IN ('ORG_ADMIN', 'BRANCH_ADMIN')) AS admins,
            (SELECT COUNT(DISTINCT u.id)::int FROM users u WHERE
               EXISTS (SELECT 1 FROM branch_roles br JOIN branches b ON b.id = br.branch_id
                       WHERE br.user_id = u.id AND br.role = 'PREACHER' AND b.organization_id = ${orgId})
               OR EXISTS (SELECT 1 FROM teachings t JOIN branches b ON b.id = t.branch_id
                       WHERE t.preacher_id = u.id AND b.organization_id = ${orgId})) AS preachers,
            (SELECT COUNT(DISTINCT f.user_id)::int FROM follows f LEFT JOIN branches fb ON fb.id = f.branch_id
               WHERE f.organization_id = ${orgId} OR fb.organization_id = ${orgId}) AS followers,
            (SELECT COUNT(DISTINCT f.user_id)::int FROM follows f LEFT JOIN branches fb ON fb.id = f.branch_id
               WHERE (f.organization_id = ${orgId} OR fb.organization_id = ${orgId}) AND f.created_at >= ${since}) AS "followersRecent",
            (SELECT COUNT(*)::int FROM follows f WHERE f.organization_id = ${orgId}) AS "organizationFollowers",
            (SELECT COUNT(*)::int FROM follows f JOIN branches fb ON fb.id = f.branch_id WHERE fb.organization_id = ${orgId}) AS "branchFollows"`,
        this.prisma.$queryRaw<
          {
            currencyCode: string;
            count: number;
            amount: number;
            countRecent: number;
            amountRecent: number;
            lastAt: Date | null;
          }[]
        >`
          SELECT p.currency_code AS "currencyCode",
            COUNT(*)::int AS count,
            COALESCE(SUM(p.amount), 0)::float8 AS amount,
            COUNT(*) FILTER (WHERE COALESCE(p.paid_at, p.created_at) >= ${since})::int AS "countRecent",
            COALESCE(SUM(p.amount) FILTER (WHERE COALESCE(p.paid_at, p.created_at) >= ${since}), 0)::float8 AS "amountRecent",
            MAX(COALESCE(p.paid_at, p.created_at)) AS "lastAt"
          FROM payments p
          JOIN branches b ON b.id = p.branch_id AND b.organization_id = ${orgId}
          WHERE p.type = 'SEED' AND p.status = 'SUCCEEDED'
          GROUP BY p.currency_code
          ORDER BY amount DESC`,
        this.prisma.$queryRaw<
          {
            day: string;
            listens: number;
            likes: number;
            followers: number;
            comments: number;
          }[]
        >`
          WITH days AS (
            SELECT generate_series(${fromDay}::date, ${toDay}::date, interval '1 day')::date AS day
          ),
          ql AS (
            SELECT ql.day, COUNT(*)::int AS n FROM qualified_listens ql ${ofOrg('ql')}
            WHERE ql.day >= ${fromDay}::date AND ${staffFree('ql.user_id')} GROUP BY 1
          ),
          lk AS (
            SELECT lk.created_at::date AS day, COUNT(*)::int AS n FROM likes lk ${ofOrg('lk')}
            WHERE lk.created_at >= ${fromDay}::date AND ${staffFree('lk.user_id')} GROUP BY 1
          ),
          fo AS (
            SELECT f.created_at::date AS day, COUNT(*)::int AS n FROM follows f
            LEFT JOIN branches fb ON fb.id = f.branch_id
            WHERE (f.organization_id = ${orgId} OR fb.organization_id = ${orgId})
              AND f.created_at >= ${fromDay}::date GROUP BY 1
          ),
          co AS (
            SELECT c.created_at::date AS day, COUNT(*)::int AS n FROM comments c ${ofOrg('c')}
            WHERE c.created_at >= ${fromDay}::date AND c.status <> 'DELETED' AND ${staffFree('c.user_id')} GROUP BY 1
          )
          SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            COALESCE(ql.n, 0) AS listens,
            COALESCE(lk.n, 0) AS likes,
            COALESCE(fo.n, 0) AS followers,
            COALESCE(co.n, 0) AS comments
          FROM days d
          LEFT JOIN ql ON ql.day = d.day
          LEFT JOIN lk ON lk.day = d.day
          LEFT JOIN fo ON fo.day = d.day
          LEFT JOIN co ON co.day = d.day
          ORDER BY d.day`,
        this.prisma.$queryRaw<
          {
            id: string;
            title: string;
            hiddenByAdmin: boolean;
            listens: number;
          }[]
        >`
          SELECT t.id::text AS id, t.title, t.hidden_by_admin AS "hiddenByAdmin", COUNT(*)::int AS listens
          FROM qualified_listens ql ${ofOrg('ql')}
          WHERE ${staffFree('ql.user_id')}
          GROUP BY t.id, t.title, t.hidden_by_admin
          ORDER BY listens DESC, t.title
          LIMIT 5`,
        this.prisma.teaching.findMany({
          where: { branch: { organizationId: id } },
          select: {
            id: true,
            title: true,
            status: true,
            publishedAt: true,
            createdAt: true,
            hiddenByAdmin: true,
            preacher: { select: { id: true, firstName: true, lastName: true } },
            branch: { select: { id: true, name: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: 5,
        }),
      ]);

    const currency = org.country;
    const inCurrency = seeds.find(
      (s) => s.currencyCode === currency.currencyCode,
    );
    return {
      days: RECENT_DAYS,
      generatedAt: new Date(),
      currency,
      teachings: teachings[0],
      engagement: engagement[0],
      structure: structure[0],
      /** Semences réussies : dans la devise du pays du ministère, et toutes devises */
      seeds: {
        count: inCurrency?.count ?? 0,
        amount: inCurrency?.amount ?? 0,
        countRecent: inCurrency?.countRecent ?? 0,
        amountRecent: inCurrency?.amountRecent ?? 0,
        lastAt: seeds.reduce<Date | null>(
          (max, s) => (s.lastAt && (!max || s.lastAt > max) ? s.lastAt : max),
          null,
        ),
        byCurrency: seeds,
      },
      series,
      topTeachings: top,
      recentTeachings: recent.map(({ preacher, ...t }) => ({
        ...t,
        preacher: { id: preacher.id, name: personName(preacher) },
      })),
    };
  }

  /** Toutes les branches (église mère d'abord), avec leurs responsables et leurs chiffres. */
  async branches(id: string) {
    await this.organization(id);
    const orgId = Prisma.sql`${id}::uuid`;
    const [rows, roles] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: string;
          name: string;
          city: string | null;
          address: string | null;
          parentId: string | null;
          isActive: boolean;
          createdAt: Date;
          teachings: number;
          published: number;
          series: number;
          members: number;
          followers: number;
          listens: number;
          seedsCount: number;
          seedsAmount: number;
        }[]
      >`
        SELECT b.id::text AS id, b.name, b.city, b.address, b.parent_id::text AS "parentId",
          b.is_active AS "isActive", b.created_at AS "createdAt",
          (SELECT COUNT(*)::int FROM teachings t WHERE t.branch_id = b.id) AS teachings,
          (SELECT COUNT(*)::int FROM teachings t WHERE t.branch_id = b.id
             AND t.status = 'PUBLISHED' AND t.published_at <= now()) AS published,
          (SELECT COUNT(*)::int FROM series s WHERE s.branch_id = b.id) AS series,
          (SELECT COUNT(DISTINCT br.user_id)::int FROM branch_roles br WHERE br.branch_id = b.id) AS members,
          (SELECT COUNT(*)::int FROM follows f WHERE f.branch_id = b.id) AS followers,
          (SELECT COUNT(*)::int FROM qualified_listens ql
             JOIN teachings t ON t.id = ql.teaching_id JOIN branches tb ON tb.id = t.branch_id
             WHERE t.branch_id = b.id AND ${staffFree('ql.user_id')}) AS listens,
          (SELECT COUNT(*)::int FROM payments p WHERE p.branch_id = b.id
             AND p.type = 'SEED' AND p.status = 'SUCCEEDED') AS "seedsCount",
          (SELECT COALESCE(SUM(p.amount), 0)::float8 FROM payments p WHERE p.branch_id = b.id
             AND p.type = 'SEED' AND p.status = 'SUCCEEDED') AS "seedsAmount"
        FROM branches b
        WHERE b.organization_id = ${orgId}
        ORDER BY (b.parent_id IS NOT NULL), b.created_at, b.id`,
      this.prisma.branchRole.findMany({
        where: {
          branch: { organizationId: id },
          role: { in: [BranchRoleType.ORG_ADMIN, BranchRoleType.BRANCH_ADMIN] },
        },
        select: {
          branchId: true,
          role: true,
          user: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const names = new Map(rows.map((b) => [b.id, b.name]));
    return {
      items: rows.map((b) => ({
        ...b,
        isMain: b.parentId === null,
        parentName: b.parentId ? (names.get(b.parentId) ?? null) : null,
        /** Responsables : administrateurs du ministère (église mère) ou de la branche */
        managers: roles
          .filter((r) => r.branchId === b.id)
          .map((r) => ({
            id: r.user.id,
            name: personName(r.user),
            role: r.role,
          })),
      })),
      total: rows.length,
    };
  }

  /** Membres de l'équipe (tout rôle de branche), avec leurs rôles dans ce ministère. */
  async team(id: string, query: AdminOrgTeamQueryDto) {
    await this.organization(id);
    const roleWhere: Prisma.BranchRoleWhereInput = {
      branch: { organizationId: id },
      ...(query.role ? { role: query.role } : {}),
    };
    const where: Prisma.UserWhereInput = {
      AND: [{ branchRoles: { some: roleWhere } }, ...userSearch(query.search)],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          ...memberSelect,
          branchRoles: {
            where: { branch: { organizationId: id } },
            select: {
              id: true,
              role: true,
              createdAt: true,
              branch: { select: { id: true, name: true, parentId: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: [
          { firstName: { sort: 'asc', nulls: 'last' } },
          { lastName: { sort: 'asc', nulls: 'last' } },
          { id: 'asc' },
        ],
        ...paginate(query),
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: await Promise.all(
        rows.map(async ({ branchRoles, ...u }) => ({
          ...(await presentUserAvatar(this.storage, u)),
          name: personName(u),
          /** Membre de l'équipe depuis (premier rôle obtenu) */
          since: branchRoles[0]?.createdAt ?? null,
          roles: branchRoles.map((r) => ({
            id: r.id,
            role: r.role,
            createdAt: r.createdAt,
            branch: {
              id: r.branch.id,
              name: r.branch.name,
              isMain: r.branch.parentId === null,
            },
          })),
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Pasteurs : comptes ayant le rôle Prédicateur dans le ministère ou au moins un
   * enseignement publié par lui ; enseignements, écoutes qualifiées (hors équipe), abonnés.
   */
  async preachers(id: string, query: AdminOrgPreachersQueryDto) {
    await this.organization(id);
    const where: Prisma.UserWhereInput = {
      AND: [
        {
          OR: [
            {
              branchRoles: {
                some: {
                  role: BranchRoleType.PREACHER,
                  branch: { organizationId: id },
                },
              },
            },
            { teachingsPreached: { some: { branch: { organizationId: id } } } },
          ],
        },
        ...userSearch(query.search),
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          ...preacherSelect,
          phone: true,
          email: true,
          status: true,
          branchRoles: {
            where: {
              branch: { organizationId: id },
              role: BranchRoleType.PREACHER,
            },
            select: { branch: { select: { id: true, name: true } } },
          },
        },
        orderBy: [
          { firstName: { sort: 'asc', nulls: 'last' } },
          { lastName: { sort: 'asc', nulls: 'last' } },
          { id: 'asc' },
        ],
        ...paginate(query),
      }),
      this.prisma.user.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const orgId = Prisma.sql`${id}::uuid`;
    const [teachingStats, listens, followers] = await Promise.all([
      ids.length
        ? this.prisma.$queryRaw<
            {
              id: string;
              teachings: number;
              published: number;
              lastPublishedAt: Date | null;
            }[]
          >`
            SELECT t.preacher_id::text AS id, COUNT(*)::int AS teachings,
              COUNT(*) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now())::int AS published,
              MAX(t.published_at) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now()) AS "lastPublishedAt"
            FROM teachings t JOIN branches tb ON tb.id = t.branch_id AND tb.organization_id = ${orgId}
            WHERE t.preacher_id = ANY(${ids}::uuid[])
            GROUP BY t.preacher_id`
        : [],
      ids.length
        ? this.prisma.$queryRaw<{ id: string; n: number }[]>`
            SELECT t.preacher_id::text AS id, COUNT(*)::int AS n
            FROM qualified_listens ql
            JOIN teachings t ON t.id = ql.teaching_id
            JOIN branches tb ON tb.id = t.branch_id AND tb.organization_id = ${orgId}
            WHERE t.preacher_id = ANY(${ids}::uuid[]) AND ${staffFree('ql.user_id')}
            GROUP BY t.preacher_id`
        : [],
      ids.length
        ? this.prisma.follow.groupBy({
            by: ['preacherId'],
            where: { preacherId: { in: ids } },
            _count: { _all: true },
          })
        : [],
    ]);
    const stats = new Map(teachingStats.map((s) => [s.id, s]));
    const listenMap = new Map(listens.map((l) => [l.id, l.n]));
    const followerMap = new Map(
      followers.map((f) => [f.preacherId, f._count._all]),
    );
    return {
      items: await Promise.all(
        rows.map(async ({ branchRoles, preacherTitle, ...u }) => ({
          ...(await presentUserAvatar(this.storage, u)),
          name: displayName(u),
          title: preacherTitle,
          branches: branchRoles.map((r) => r.branch),
          teachings: stats.get(u.id)?.teachings ?? 0,
          published: stats.get(u.id)?.published ?? 0,
          lastPublishedAt: stats.get(u.id)?.lastPublishedAt ?? null,
          /** Écoutes qualifiées de ses enseignements dans ce ministère */
          listens: listenMap.get(u.id) ?? 0,
          /** Fidèles qui suivent ce prédicateur (tous ministères) */
          followers: followerMap.get(u.id) ?? 0,
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Séries et podcasts : épisodes, épisodes publiés, écoutes qualifiées (hors équipe). */
  async series(id: string, query: AdminOrgSeriesQueryDto) {
    await this.organization(id);
    const where: Prisma.SeriesWhereInput = {
      AND: [
        { branch: { organizationId: id } },
        query.type ? { type: query.type } : {},
        ...searchWords(query.search).map((w) => ({
          title: { contains: w, mode: 'insensitive' as const },
        })),
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.series.findMany({
        where,
        select: {
          id: true,
          type: true,
          title: true,
          description: true,
          createdAt: true,
          updatedAt: true,
          branch: { select: { id: true, name: true, parentId: true } },
          cover: { select: coverImageSelect },
          _count: { select: { teachings: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.series.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const stats = ids.length
      ? await this.prisma.$queryRaw<
          {
            id: string;
            published: number;
            listens: number;
            lastPublishedAt: Date | null;
          }[]
        >`
          SELECT t.series_id::text AS id,
            COUNT(DISTINCT t.id) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now())::int AS published,
            MAX(t.published_at) FILTER (WHERE t.status = 'PUBLISHED' AND t.published_at <= now()) AS "lastPublishedAt",
            (SELECT COUNT(*)::int FROM qualified_listens ql
               JOIN teachings t2 ON t2.id = ql.teaching_id JOIN branches tb ON tb.id = t2.branch_id
               WHERE t2.series_id = t.series_id AND ${staffFree('ql.user_id')}) AS listens
          FROM teachings t
          WHERE t.series_id = ANY(${ids}::uuid[])
          GROUP BY t.series_id`
      : [];
    const byId = new Map(stats.map((s) => [s.id, s]));
    return {
      items: await Promise.all(
        rows.map(async ({ cover, branch, _count, ...s }) => ({
          ...s,
          branch: {
            id: branch.id,
            name: branch.name,
            isMain: branch.parentId === null,
          },
          coverUrl: (await resolveCover(this.storage, { series: cover }))
            .coverUrl,
          episodes: _count.teachings,
          published: byId.get(s.id)?.published ?? 0,
          lastPublishedAt: byId.get(s.id)?.lastPublishedAt ?? null,
          listens: byId.get(s.id)?.listens ?? 0,
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Semences et finances : synthèse (par statut, soldes des portefeuilles, retraits) et
   * liste paginée des paiements reçus (semences par défaut).
   */
  async finances(id: string, query: AdminOrgPaymentsQueryDto) {
    const org = await this.organization(id);
    const orgId = Prisma.sql`${id}::uuid`;
    // Sans type demandé : semences, achats et billets
    const type = query.type ?? null;
    const typeSql = type
      ? Prisma.sql`p.type::text = ${type}`
      : Prisma.sql`p.type::text IN (${Prisma.join([...TRANSACTION_TYPES])})`;
    const where: Prisma.PaymentWhereInput = {
      branch: { organizationId: id },
      type: type ?? { in: [...TRANSACTION_TYPES] },
      ...(query.status ? { status: query.status } : {}),
    };
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    monthStart.setUTCMonth(monthStart.getUTCMonth() - 11);
    const [
      rows,
      total,
      byStatus,
      wallets,
      withdrawals,
      fees,
      byType,
      feeSplit,
      monthly,
    ] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        select: {
          id: true,
          reference: true,
          type: true,
          status: true,
          amount: true,
          totalAmount: true,
          serviceFeeAmount: true,
          feeBearer: true,
          providerFeeEstimate: true,
          currencyCode: true,
          message: true,
          paidAt: true,
          createdAt: true,
          payerPhone: true,
          payer: { select: { id: true, firstName: true, lastName: true } },
          teaching: { select: { id: true, title: true } },
          branch: { select: { id: true, name: true } },
          paymentMethod: { select: { name: true, type: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.payment.count({ where }),
      this.prisma.$queryRaw<
        { status: string; count: number; amount: number }[]
      >`
        SELECT p.status::text AS status, COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0)::float8 AS amount
        FROM payments p JOIN branches b ON b.id = p.branch_id AND b.organization_id = ${orgId}
        WHERE ${typeSql}
        GROUP BY p.status`,
      this.prisma.$queryRaw<
        {
          branchId: string;
          branchName: string;
          currencyCode: string;
          balance: number;
          available: number;
          reserved: number;
        }[]
      >`
        SELECT b.id::text AS "branchId", b.name AS "branchName", w.currency_code AS "currencyCode",
          COALESCE(SUM(le.amount), 0)::float8 AS balance,
          COALESCE(SUM(le.amount) FILTER (WHERE le.available_at <= now()), 0)::float8 AS available,
          COALESCE((SELECT SUM(wd.amount) FROM withdrawals wd WHERE wd.wallet_id = w.id
            AND wd.status::text IN ('REQUESTED', 'APPROVED', 'PROCESSING')), 0)::float8 AS reserved
        FROM branches b
        JOIN wallets w ON w.branch_id = b.id
        LEFT JOIN ledger_entries le ON le.wallet_id = w.id
        WHERE b.organization_id = ${orgId}
        GROUP BY b.id, b.name, w.id, w.currency_code
        ORDER BY b.name`,
      this.prisma.$queryRaw<
        {
          status: string;
          count: number;
          amount: number;
          fees: number;
          net: number;
        }[]
      >`
        SELECT wd.status::text AS status, COUNT(*)::int AS count, COALESCE(SUM(wd.amount), 0)::float8 AS amount,
          COALESCE(SUM(wd.fee_amount), 0)::float8 AS fees,
          COALESCE(SUM(COALESCE(wd.net_amount, wd.amount)), 0)::float8 AS net
        FROM withdrawals wd
        JOIN wallets w ON w.id = wd.wallet_id
        JOIN branches b ON b.id = w.branch_id AND b.organization_id = ${orgId}
        GROUP BY wd.status`,
      // Frais de service encaissés (paiements réussis de ce type) : FA, FAF estimé, CE estimée
      this.prisma.payment.aggregate({
        where: {
          ...where,
          status: PaymentStatus.SUCCEEDED,
          serviceFeeAmount: { not: null },
        },
        _sum: {
          serviceFeeAmount: true,
          providerFeeEstimate: true,
          providerFeeReported: true,
        },
      }),
      // Encaissé par type (paiements réussis) : nombre, prix, total payé
      this.prisma.$queryRaw<
        { type: string; count: number; price: number; total: number }[]
      >`
        SELECT p.type::text AS type, COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0)::float8 AS price,
          COALESCE(SUM(${PAYMENT_TOTAL}), 0)::float8 AS total
        FROM payments p JOIN branches b ON b.id = p.branch_id AND b.organization_id = ${orgId}
        WHERE ${PAID_PAYMENT} AND p.type::text IN (${Prisma.join([...TRANSACTION_TYPES])})
        GROUP BY p.type`,
      // Frais de service payés par les fidèles / pris en charge par le ministère
      this.prisma.$queryRaw<{ payers: number; ministry: number }[]>`
        SELECT COALESCE(SUM(${FEE_BY_PAYER}), 0)::float8 AS payers,
          COALESCE(SUM(${FEE_BY_MINISTRY}), 0)::float8 AS ministry
        FROM payments p JOIN branches b ON b.id = p.branch_id AND b.organization_id = ${orgId}
        WHERE ${PAID_PAYMENT} AND p.type::text IN (${Prisma.join([...TRANSACTION_TYPES])})`,
      // 12 derniers mois : semences et ventes boutique (prix)
      this.prisma.$queryRaw<
        { month: string; type: string; count: number; amount: number }[]
      >`
        SELECT to_char(date_trunc('month', p.paid_at), 'YYYY-MM') AS month, p.type::text AS type,
          COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0)::float8 AS amount
        FROM payments p JOIN branches b ON b.id = p.branch_id AND b.organization_id = ${orgId}
        WHERE ${PAID_PAYMENT} AND p.type::text IN ('SEED', 'PURCHASE') AND p.paid_at >= ${monthStart}
        GROUP BY 1, 2 ORDER BY 1`,
    ]);
    const feeCollected = Number(fees._sum.serviceFeeAmount ?? 0);
    const feeProvider = Number(fees._sum.providerFeeEstimate ?? 0);
    const pendingStatuses: string[] = [
      WithdrawalStatus.REQUESTED,
      WithdrawalStatus.APPROVED,
      WithdrawalStatus.PROCESSING,
    ];
    return {
      currency: org.country,
      type,
      summary: {
        byStatus,
        wallets,
        walletTotals: {
          total: wallets.reduce((n, w) => n + w.balance + w.reserved, 0),
          available: wallets.reduce((n, w) => n + w.available, 0),
          reserved: wallets.reduce((n, w) => n + w.reserved, 0),
        },
        seeds: byType.find((t) => t.type === 'SEED') ?? {
          type: 'SEED',
          count: 0,
          price: 0,
          total: 0,
        },
        shop: byType.find((t) => t.type === 'PURCHASE') ?? {
          type: 'PURCHASE',
          count: 0,
          price: 0,
          total: 0,
        },
        serviceFeesSplit: feeSplit[0] ?? { payers: 0, ministry: 0 },
        monthly,
        // FA encaissé, FAF (FineoPay) estimé avec le taux du pays, CE (Eclesify) estimée = FA − FAF
        serviceFees: {
          collected: feeCollected,
          providerEstimate: feeProvider,
          ecclesifyEstimate: feeCollected - feeProvider,
          providerReported: Number(fees._sum.providerFeeReported ?? 0),
        },
        withdrawals: {
          byStatus: withdrawals,
          pendingCount: withdrawals
            .filter((w) => pendingStatuses.includes(w.status))
            .reduce((n, w) => n + w.count, 0),
          pendingAmount: withdrawals
            .filter((w) => pendingStatuses.includes(w.status))
            .reduce((n, w) => n + w.amount, 0),
          paidAmount: withdrawals
            .filter((w) => w.status === WithdrawalStatus.PAID)
            .reduce((n, w) => n + w.amount, 0),
          paidNet: withdrawals
            .filter((w) => w.status === WithdrawalStatus.PAID)
            .reduce((n, w) => n + w.net, 0),
          paidCount: withdrawals
            .filter((w) => w.status === WithdrawalStatus.PAID)
            .reduce((n, w) => n + w.count, 0),
          feesPaid: withdrawals
            .filter((w) => w.status === WithdrawalStatus.PAID)
            .reduce((n, w) => n + w.fees, 0),
        },
      },
      items: rows.map(
        ({
          amount,
          totalAmount,
          serviceFeeAmount,
          providerFeeEstimate,
          payer,
          ...p
        }) => ({
          ...p,
          amount: Number(amount),
          total: Number(totalAmount ?? amount),
          serviceFee: Number(serviceFeeAmount ?? 0),
          providerFeeEstimate:
            providerFeeEstimate === null ? null : Number(providerFeeEstimate),
          payer: payer ? { id: payer.id, name: personName(payer) } : null,
        }),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }
}

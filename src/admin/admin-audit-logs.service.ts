import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import { AdminAuditLogsQueryDto } from './dto/admin.dto';

/** Une date seule (AAAA-MM-JJ) en borne de fin couvre toute la journée. */
function endBound(to: string): Date {
  const date = new Date(to);
  return /^\d{4}-\d{2}-\d{2}$/.test(to)
    ? new Date(date.getTime() + 86_400_000 - 1)
    : date;
}

/** Condition SQL : l'action concerne ce ministère (lui-même ou un de ses éléments). */
function concernsOrganization(organizationId: string): Prisma.Sql {
  const org = Prisma.sql`${organizationId}::uuid`;
  return Prisma.sql`(
    (a.entity_type = 'organization' AND a.entity_id = ${organizationId})
    OR (a.entity_type = 'branch' AND a.entity_id IN (
          SELECT b.id::text FROM branches b WHERE b.organization_id = ${org}))
    OR (a.entity_type = 'teaching' AND a.entity_id IN (
          SELECT t.id::text FROM teachings t JOIN branches b ON b.id = t.branch_id
          WHERE b.organization_id = ${org}))
    OR (a.entity_type = 'series' AND a.entity_id IN (
          SELECT s.id::text FROM series s JOIN branches b ON b.id = s.branch_id
          WHERE b.organization_id = ${org}))
    OR (a.entity_type = 'comment' AND a.entity_id IN (
          SELECT c.id::text FROM comments c JOIN teachings t ON t.id = c.teaching_id
          JOIN branches b ON b.id = t.branch_id WHERE b.organization_id = ${org}))
    OR (a.entity_type = 'testimony' AND a.entity_id IN (
          SELECT x.id::text FROM testimonies x JOIN teachings t ON t.id = x.teaching_id
          JOIN branches b ON b.id = t.branch_id WHERE b.organization_id = ${org}))
    OR (a.entity_type = 'organization_document' AND a.entity_id IN (
          SELECT d.id::text FROM organization_documents d WHERE d.organization_id = ${org}))
    OR (a.data ->> 'organizationId' = ${organizationId})
  )`;
}

/** Journal d'activité global (Super Admin), toutes organisations confondues. */
@Injectable()
export class AdminAuditLogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async list(query: AdminAuditLogsQueryDto) {
    const conditions: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (query.actor) {
      conditions.push(Prisma.sql`a.actor_id = ${query.actor}::uuid`);
    }
    if (query.action) {
      conditions.push(
        Prisma.sql`(a.action = ${query.action} OR a.action LIKE ${`${query.action}.%`})`,
      );
    }
    if (query.entityType) {
      conditions.push(Prisma.sql`a.entity_type = ${query.entityType}`);
    }
    if (query.entityId) {
      conditions.push(Prisma.sql`a.entity_id = ${query.entityId}`);
    }
    if (query.organizationId) {
      conditions.push(concernsOrganization(query.organizationId));
    }
    if (query.from) {
      conditions.push(Prisma.sql`a.created_at >= ${new Date(query.from)}`);
    }
    if (query.to) {
      conditions.push(Prisma.sql`a.created_at <= ${endBound(query.to)}`);
    }
    const where = Prisma.join(conditions, ' AND ');

    const [ids, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT a.id::text AS id FROM audit_logs a WHERE ${where}
        ORDER BY a.created_at DESC, a.id
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`,
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT COUNT(*)::int AS total FROM audit_logs a WHERE ${where}`,
    ]);
    const rows = await this.prisma.auditLog.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      include: {
        actor: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            isSuperAdmin: true,
            ...userAvatarSelect,
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    const [labels, organizations] = await Promise.all([
      this.entityLabels(rows),
      this.organizationsOf(rows),
    ]);
    return {
      items: await Promise.all(
        rows.map(async (r) => ({
          id: r.id,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          /** Nom lisible de l'élément (titre, nom…), s'il existe encore */
          entityLabel: r.entityId ? (labels.get(r.entityId) ?? null) : null,
          /** Ministère concerné, s'il est connu */
          organization: r.entityId
            ? (organizations.get(`${r.entityType}:${r.entityId}`) ?? null)
            : null,
          data: r.data,
          createdAt: r.createdAt,
          actor: r.actor
            ? await presentUserAvatar(this.storage, r.actor)
            : null,
        })),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Identifiants des éléments d'un type donné. */
  private idsOf(
    rows: { entityType: string; entityId: string | null }[],
    type: string,
  ) {
    const uuid = /^[0-9a-f-]{36}$/i;
    return [
      ...new Set(
        rows
          .filter(
            (r) => r.entityType === type && r.entityId && uuid.test(r.entityId),
          )
          .map((r) => r.entityId as string),
      ),
    ];
  }

  /** Titres et noms des éléments concernés, en une requête par type. */
  private async entityLabels(
    rows: { entityType: string; entityId: string | null }[],
  ) {
    const ids = (t: string) => this.idsOf(rows, t);
    const [
      organizations,
      teachings,
      series,
      branches,
      users,
      media,
      comments,
      countries,
      themes,
      collections,
      documents,
      testimonies,
      needs,
    ] = await Promise.all([
      this.prisma.organization.findMany({
        where: { id: { in: ids('organization') } },
        select: { id: true, name: true },
      }),
      this.prisma.teaching.findMany({
        where: { id: { in: ids('teaching') } },
        select: { id: true, title: true },
      }),
      this.prisma.series.findMany({
        where: { id: { in: ids('series') } },
        select: { id: true, title: true },
      }),
      this.prisma.branch.findMany({
        where: { id: { in: ids('branch') } },
        select: { id: true, name: true },
      }),
      this.prisma.user.findMany({
        where: { id: { in: ids('user') } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.prisma.mediaFile.findMany({
        where: { id: { in: ids('media') } },
        select: { id: true, originalName: true },
      }),
      this.prisma.comment.findMany({
        where: { id: { in: ids('comment') } },
        select: { id: true, teaching: { select: { title: true } } },
      }),
      this.prisma.country.findMany({
        where: { id: { in: ids('country') } },
        select: { id: true, name: true },
      }),
      this.prisma.theme.findMany({
        where: { id: { in: ids('theme') } },
        select: { id: true, name: true },
      }),
      this.prisma.featuredCollection.findMany({
        where: { id: { in: ids('featured_collection') } },
        select: { id: true, title: true },
      }),
      this.prisma.organizationDocument.findMany({
        where: { id: { in: ids('organization_document') } },
        select: {
          id: true,
          type: true,
          organization: { select: { name: true } },
        },
      }),
      this.prisma.testimony.findMany({
        where: { id: { in: ids('testimony') } },
        select: { id: true, teaching: { select: { title: true } } },
      }),
      this.prisma.lifeNeed.findMany({
        where: { id: { in: ids('life_need') } },
        select: { id: true, shortLabel: true },
      }),
    ]);
    const labels = new Map<string, string>();
    needs.forEach((n) => labels.set(n.id, n.shortLabel));
    organizations.forEach((o) => labels.set(o.id, o.name));
    teachings.forEach((t) => labels.set(t.id, t.title));
    series.forEach((s) => labels.set(s.id, s.title));
    branches.forEach((b) => labels.set(b.id, b.name));
    users.forEach((u) =>
      labels.set(
        u.id,
        [u.firstName, u.lastName].filter(Boolean).join(' ') || 'Sans nom',
      ),
    );
    media.forEach((m) => m.originalName && labels.set(m.id, m.originalName));
    comments.forEach((c) =>
      labels.set(c.id, `Commentaire sur « ${c.teaching.title} »`),
    );
    testimonies.forEach((x) =>
      labels.set(x.id, `Témoignage sur « ${x.teaching.title} »`),
    );
    countries.forEach((c) => labels.set(c.id, c.name));
    themes.forEach((t) => labels.set(t.id, t.name));
    collections.forEach((c) => labels.set(c.id, c.title));
    documents.forEach((d) =>
      labels.set(d.id, `Justificatif de ${d.organization.name}`),
    );
    return labels;
  }

  /** Ministère de chaque élément (organisation, branche, enseignement, série, document). */
  private async organizationsOf(
    rows: { entityType: string; entityId: string | null }[],
  ) {
    const ids = (t: string) => this.idsOf(rows, t);
    const orgSelect = { select: { id: true, name: true, acronym: true } };
    const [orgs, branches, teachings, series, documents, testimonies] =
      await Promise.all([
        this.prisma.organization.findMany({
          where: { id: { in: ids('organization') } },
          select: { id: true, name: true, acronym: true },
        }),
        this.prisma.branch.findMany({
          where: { id: { in: ids('branch') } },
          select: { id: true, organization: orgSelect },
        }),
        this.prisma.teaching.findMany({
          where: { id: { in: ids('teaching') } },
          select: { id: true, branch: { select: { organization: orgSelect } } },
        }),
        this.prisma.series.findMany({
          where: { id: { in: ids('series') } },
          select: { id: true, branch: { select: { organization: orgSelect } } },
        }),
        this.prisma.organizationDocument.findMany({
          where: { id: { in: ids('organization_document') } },
          select: { id: true, organization: orgSelect },
        }),
        this.prisma.testimony.findMany({
          where: { id: { in: ids('testimony') } },
          select: {
            id: true,
            teaching: {
              select: { branch: { select: { organization: orgSelect } } },
            },
          },
        }),
      ]);
    type Org = { id: string; name: string; acronym: string | null };
    const map = new Map<string, Org>();
    orgs.forEach((o) => map.set(`organization:${o.id}`, o));
    branches.forEach((b) => map.set(`branch:${b.id}`, b.organization));
    teachings.forEach((t) =>
      map.set(`teaching:${t.id}`, t.branch.organization),
    );
    series.forEach((s) => map.set(`series:${s.id}`, s.branch.organization));
    documents.forEach((d) =>
      map.set(`organization_document:${d.id}`, d.organization),
    );
    testimonies.forEach((x) =>
      map.set(`testimony:${x.id}`, x.teaching.branch.organization),
    );
    return map;
  }
}

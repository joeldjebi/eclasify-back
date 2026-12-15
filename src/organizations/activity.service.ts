import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { BranchRoleType, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsQueryDto } from './dto/audit-logs-query.dto';

/**
 * Journal d'activité d'une organisation (lecture seule, ORG_ADMIN) : actions tracées sur
 * le ministère, ses branches, ses enseignements, séries, commentaires, fichiers et prédicateurs.
 */
@Injectable()
export class ActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async list(userId: string, organizationId: string, query: AuditLogsQueryDto) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const org = Prisma.sql`${organizationId}::uuid`;
    const filters = Prisma.sql`
      (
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
        OR (a.entity_type IN ('user', 'media', 'live') AND a.data ->> 'organizationId' = ${organizationId})
      )
      ${query.entityType ? Prisma.sql`AND a.entity_type = ${query.entityType}` : Prisma.empty}
      ${query.action ? Prisma.sql`AND (a.action = ${query.action} OR a.action LIKE ${`${query.action}.%`})` : Prisma.empty}
      ${query.actorId ? Prisma.sql`AND a.actor_id = ${query.actorId}::uuid` : Prisma.empty}`;

    const [ids, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT a.id::text AS id FROM audit_logs a WHERE ${filters}
        ORDER BY a.created_at DESC, a.id
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`,
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT COUNT(*)::int AS total FROM audit_logs a WHERE ${filters}`,
    ]);
    const rows = await this.prisma.auditLog.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      include: {
        actor: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    const labels = await this.entityLabels(rows);
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        /** Nom lisible de l'élément (titre, nom de branche…), s'il existe encore */
        entityLabel: r.entityId ? (labels.get(r.entityId) ?? null) : null,
        data: r.data,
        createdAt: r.createdAt,
        actor: r.actor,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Titres et noms des éléments concernés, en une requête par type. */
  private async entityLabels(
    rows: { entityType: string; entityId: string | null }[],
  ) {
    const idsOf = (type: string) => [
      ...new Set(
        rows
          .filter((r) => r.entityType === type && r.entityId)
          .map((r) => r.entityId as string),
      ),
    ];
    const [teachings, series, branches, users, media, comments] =
      await Promise.all([
        this.prisma.teaching.findMany({
          where: { id: { in: idsOf('teaching') } },
          select: { id: true, title: true },
        }),
        this.prisma.series.findMany({
          where: { id: { in: idsOf('series') } },
          select: { id: true, title: true },
        }),
        this.prisma.branch.findMany({
          where: { id: { in: idsOf('branch') } },
          select: { id: true, name: true },
        }),
        this.prisma.user.findMany({
          where: { id: { in: idsOf('user') } },
          select: { id: true, firstName: true, lastName: true },
        }),
        this.prisma.mediaFile.findMany({
          where: { id: { in: idsOf('media') } },
          select: { id: true, originalName: true },
        }),
        this.prisma.comment.findMany({
          where: { id: { in: idsOf('comment') } },
          select: { id: true, teaching: { select: { title: true } } },
        }),
      ]);
    const lives = await this.prisma.liveStream.findMany({
      where: { id: { in: idsOf('live') } },
      select: { id: true, title: true },
    });
    const labels = new Map<string, string>();
    lives.forEach((l) => labels.set(l.id, l.title));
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
    return labels;
  }
}

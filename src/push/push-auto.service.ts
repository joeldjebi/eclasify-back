import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import {
  LiveReviewStatus,
  LiveStatus,
  Prisma,
  PushCampaignKind,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';

/** Un enseignement n'est notifié que s'il est devenu visible il y a moins de 48 h (jamais d'ancien contenu). */
const TEACHING_MAX_AGE_MS = 48 * 3_600_000;
/** Un live n'est notifié que s'il a démarré (ou été validé) il y a moins de 2 h. */
const LIVE_MAX_AGE_MS = 2 * 3_600_000;
const DAY_MS = 86_400_000;
const PAGE = 2000;
const TOP_CACHE_MS = 10 * 60_000;
/** Campagne automatique restée « en cours de constitution » après un arrêt brutal : refermée après ce délai. */
const STALE_BUILD_MS = 10 * 60_000;

/** Élément à annoncer : un enseignement publié ou un live qui démarre. */
export interface AutoItem {
  id: string;
  type: 'teaching' | 'live';
  organizationId: string;
  organizationSlug: string;
  /** Branche concernée (null : tout le ministère, pour un live) */
  branchId: string | null;
  preacherId: string | null;
  /** Nom de l'église affiché dans la notification */
  church: string;
  title: string;
  preacher: string | null;
  /** Serviteur de Dieu propriétaire de la chaîne qui publie (null pour une église) */
  servant?: { id: string; slug: string } | null;
}

interface Texts {
  title: string;
  body: string;
  titleEn: string;
  bodyEn: string;
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** Textes d'une notification pour 1 ou plusieurs éléments d'une même église (FR + EN). */
export function buildTexts(items: AutoItem[]): Texts {
  const first = items[0];
  if (first.type === 'live') {
    return {
      title: cut(`${first.church} est en direct`, 100),
      body: cut(first.title, 500),
      titleEn: cut(`${first.church} is live`, 100),
      bodyEn: cut(first.title, 500),
    };
  }
  if (items.length === 1) {
    const body = first.preacher
      ? `${first.title} — ${first.preacher}`
      : first.title;
    return {
      title: cut(`Nouveau message de ${first.church}`, 100),
      body: cut(body, 500),
      titleEn: cut(`New message from ${first.church}`, 100),
      bodyEn: cut(body, 500),
    };
  }
  const list = cut(items.map((i) => i.title).join(' · '), 500);
  return {
    title: cut(`${items.length} nouveaux messages de ${first.church}`, 100),
    body: list,
    titleEn: cut(`${items.length} new messages from ${first.church}`, 100),
    bodyEn: list,
  };
}

/** Lien d'ouverture : l'enseignement ou le live ; l'église quand plusieurs messages sont regroupés. */
export function buildRoute(items: AutoItem[]): string {
  const first = items[0];
  if (first.type === 'live') return `eclesify://app/live/${first.id}`;
  if (items.length === 1) return `eclesify://app/t/${first.id}`;
  // Plusieurs messages regroupés : la page de l'église, ou celle du serviteur
  if (first.servant) return `eclesify://app/servants/${first.servant.slug}`;
  return `eclesify://app/home/org/${first.organizationSlug}`;
}

/**
 * Notifications automatiques : un enseignement devenu visible (publication immédiate, programmée
 * ou validée, média prêt) ou un live qui démarre (ou vient d'être validé) est annoncé aux fidèles
 * qui suivent le ministère, la branche ou le prédicateur ; à défaut d'abonnement, aux fidèles
 * sans aucun abonnement pour les églises/prédicateurs les plus suivis (1 par jour au plus).
 *
 * Aucun hook dans les services de publication : la file (PushWorker) appelle `scan()` toutes les
 * 30 s. La prise en charge d'un contenu est atomique (colonne auto_pushed_at), donc jamais deux
 * fois, même avec plusieurs instances. L'envoi réel passe par les campagnes et le worker existants.
 */
@Injectable()
export class PushAutoService {
  private readonly logger = new Logger('PushAuto');
  private topCache: {
    at: number;
    orgs: Set<string>;
    preachers: Set<string>;
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get enabled(): boolean {
    const flag = this.config.get('PUSH_AUTO_ENABLED', { infer: true });
    if (flag !== undefined) return flag;
    return this.config.get('NODE_ENV', { infer: true }) !== NodeEnv.Test;
  }

  /** Une passe : lives puis enseignements. Renvoie le nombre de campagnes créées. */
  async scan(now = new Date()): Promise<number> {
    if (!this.enabled) return 0;
    let created = 0;
    try {
      await this.closeStale(now);
      created += await this.scanLives(now);
      created += await this.scanTeachings(now);
    } catch (error) {
      this.logger.warn(
        `Passe automatique reportée : ${String((error as Error)?.message ?? error).slice(0, 200)}`,
      );
    }
    return created;
  }

  // ───────────────────────── Lives ─────────────────────────

  private async scanLives(now: Date): Promise<number> {
    const rows = await this.prisma.liveStream.findMany({
      where: {
        status: LiveStatus.LIVE,
        autoPushedAt: null,
        reviewStatus: LiveReviewStatus.APPROVED,
        hiddenByAdmin: false,
        updatedAt: { gte: new Date(now.getTime() - LIVE_MAX_AGE_MS) },
        organization: { verificationStatus: VerificationStatus.VERIFIED },
        OR: [{ branchId: null }, { branch: { isActive: true } }],
      },
      take: 50,
      orderBy: { updatedAt: 'asc' },
      select: {
        id: true,
        title: true,
        branchId: true,
        organization: { select: { id: true, name: true, slug: true } },
        branch: { select: { name: true } },
      },
    });
    let created = 0;
    for (const row of rows) {
      const claimed = await this.prisma.liveStream.updateMany({
        where: { id: row.id, autoPushedAt: null },
        data: { autoPushedAt: now },
      });
      if (claimed.count === 0) continue;
      created += await this.dispatch(
        [
          {
            id: row.id,
            type: 'live',
            organizationId: row.organization.id,
            organizationSlug: row.organization.slug,
            branchId: row.branchId,
            preacherId: null,
            church: row.branch?.name ?? row.organization.name,
            title: row.title,
            preacher: null,
          },
        ],
        now,
      );
    }
    return created;
  }

  // ─────────────────────── Enseignements ───────────────────────

  private async scanTeachings(now: Date): Promise<number> {
    const windowMs =
      this.config.get('PUSH_AUTO_GROUP_WINDOW_MIN', { infer: true }) * 60_000;
    const rows = await this.prisma.teaching.findMany({
      where: {
        AND: [
          visibleTeaching(),
          {
            autoPushedAt: null,
            // Fenêtre de regroupement : on attend que la série de publications se calme
            publishedAt: {
              lte: new Date(now.getTime() - windowMs),
              gte: new Date(now.getTime() - TEACHING_MAX_AGE_MS),
            },
          },
        ],
      },
      take: 200,
      orderBy: { publishedAt: 'asc' },
      select: {
        id: true,
        title: true,
        branchId: true,
        preacherId: true,
        preacher: { select: { firstName: true, lastName: true } },
        branch: {
          select: {
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
                // Chaîne d'un serviteur : annoncée sous son nom
                servantChannel: {
                  select: { id: true, slug: true, displayName: true },
                },
              },
            },
          },
        },
      },
    });
    const claimed: typeof rows = [];
    for (const row of rows) {
      const r = await this.prisma.teaching.updateMany({
        where: { id: row.id, autoPushedAt: null },
        data: { autoPushedAt: now },
      });
      if (r.count > 0) claimed.push(row);
    }
    // Regroupement par église (ministère) : « 3 nouveaux messages de X »
    const byOrg = new Map<string, AutoItem[]>();
    for (const row of claimed) {
      const org = row.branch.organization;
      const servant = org.servantChannel;
      const preacher = servant
        ? ''
        : [row.preacher.firstName, row.preacher.lastName]
            .filter(Boolean)
            .join(' ')
            .trim();
      const list = byOrg.get(org.id) ?? [];
      list.push({
        id: row.id,
        type: 'teaching',
        organizationId: org.id,
        organizationSlug: org.slug,
        branchId: row.branchId,
        preacherId: row.preacherId,
        church: servant?.displayName ?? org.name,
        title: row.title,
        preacher: preacher || null,
        servant: servant ? { id: servant.id, slug: servant.slug } : null,
      });
      byOrg.set(org.id, list);
    }
    let created = 0;
    for (const items of byOrg.values())
      created += await this.dispatch(items, now);
    return created;
  }

  // ─────────────────────── Destinataires ───────────────────────

  private reachableUser(): Prisma.UserWhereInput {
    return {
      status: 'ACTIVE',
      deletedAt: null,
      pushEnabled: true,
      pushDevices: { some: {} },
    };
  }

  /** Fidèles abonnés au ministère, à la branche ou au prédicateur de l'élément. */
  private async followersOf(item: AutoItem): Promise<string[]> {
    let branchIds: string[] = [];
    if (item.branchId) branchIds = [item.branchId];
    else {
      const branches = await this.prisma.branch.findMany({
        where: { organizationId: item.organizationId },
        select: { id: true },
      });
      branchIds = branches.map((b) => b.id);
    }
    const or: Prisma.FollowWhereInput[] = [
      { organizationId: item.organizationId },
      { branchId: { in: branchIds } },
    ];
    if (item.preacherId) or.push({ preacherId: item.preacherId });
    const rows = await this.prisma.follow.findMany({
      where: { OR: or, user: this.reachableUser() },
      distinct: ['userId'],
      select: { userId: true },
    });
    const ids = new Set(rows.map((r) => r.userId));
    // Abonnés du serviteur de Dieu
    if (item.servant) {
      const servantFollowers = await this.prisma.servantFollow.findMany({
        where: { servantId: item.servant.id, user: this.reachableUser() },
        select: { userId: true },
      });
      for (const f of servantFollowers) ids.add(f.userId);
    }
    return [...ids];
  }

  /** Églises et prédicateurs les plus suivis (top N configurable), gardés 10 minutes. */
  private async topTargets() {
    if (this.topCache && Date.now() - this.topCache.at < TOP_CACHE_MS) {
      return this.topCache;
    }
    const n = this.config.get('PUSH_AUTO_DISCOVERY_TOP', { infer: true });
    const orgs = new Set<string>();
    const preachers = new Set<string>();
    if (n > 0) {
      const [orgFollows, branchFollows, preacherFollows] = await Promise.all([
        this.prisma.follow.groupBy({
          by: ['organizationId'],
          where: { organizationId: { not: null } },
          _count: { _all: true },
        }),
        this.prisma.follow.groupBy({
          by: ['branchId'],
          where: { branchId: { not: null } },
          _count: { _all: true },
        }),
        this.prisma.follow.groupBy({
          by: ['preacherId'],
          where: { preacherId: { not: null } },
          _count: { _all: true },
        }),
      ]);
      const score = new Map<string, number>();
      for (const r of orgFollows) {
        score.set(
          r.organizationId!,
          (score.get(r.organizationId!) ?? 0) + r._count._all,
        );
      }
      if (branchFollows.length) {
        const branches = await this.prisma.branch.findMany({
          where: { id: { in: branchFollows.map((b) => b.branchId!) } },
          select: { id: true, organizationId: true },
        });
        const orgOf = new Map(branches.map((b) => [b.id, b.organizationId]));
        for (const r of branchFollows) {
          const org = orgOf.get(r.branchId!);
          if (org) score.set(org, (score.get(org) ?? 0) + r._count._all);
        }
      }
      const rank = (entries: [string, number][]) =>
        entries
          .sort((a, b) => b[1] - a[1])
          .slice(0, n)
          .map(([id]) => id);
      rank([...score.entries()]).forEach((id) => orgs.add(id));
      rank(
        preacherFollows.map((r): [string, number] => [
          r.preacherId!,
          r._count._all,
        ]),
      ).forEach((id) => preachers.add(id));
    }
    this.topCache = { at: Date.now(), orgs, preachers };
    return this.topCache;
  }

  /** Fidèles sans aucun abonnement, joignables, pas encore servis aujourd'hui. */
  private async discoveryUsers(exclude: Set<string>): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.user.findMany({
        where: {
          ...this.reachableUser(),
          follows: { none: {} },
          servantFollows: { none: {} },
        },
        orderBy: { id: 'asc' },
        take: PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true },
      });
      if (page.length === 0) break;
      cursor = page[page.length - 1].id;
      ids.push(...page.map((u) => u.id).filter((id) => !exclude.has(id)));
      if (page.length < PAGE) break;
    }
    return ids;
  }

  /**
   * Fidèles ayant atteint le plafond de 24 h glissantes, et fidèles déjà servis en « découverte »
   * sur la même période (une découverte par jour).
   */
  async blockedUsers(
    userIds: string[],
    now: Date,
  ): Promise<{ capped: Set<string>; discovered: Set<string> }> {
    const max = this.config.get('PUSH_AUTO_MAX_PER_DAY', { infer: true });
    const since = new Date(now.getTime() - DAY_MS);
    const capped = new Set<string>();
    const discovered = new Set<string>();
    for (let i = 0; i < userIds.length; i += PAGE) {
      const chunk = userIds.slice(i, i + PAGE);
      const rows = await this.prisma.$queryRaw<
        { user_id: string; total: number; discovery: number }[]
      >(Prisma.sql`
        SELECT d.user_id::text AS user_id,
               COUNT(DISTINCT d.campaign_id)::int AS total,
               (COUNT(DISTINCT d.campaign_id) FILTER (WHERE c.kind = 'AUTO_DISCOVERY'))::int AS discovery
        FROM push_deliveries d
        JOIN push_campaigns c ON c.id = d.campaign_id
        WHERE d.user_id = ANY(${chunk}::uuid[])
          AND c.kind <> 'MANUAL'
          AND d.status <> 'FAILED'
          AND d.created_at >= ${since}
        GROUP BY d.user_id`);
      for (const r of rows) {
        if (r.total >= max) capped.add(r.user_id);
        if (r.discovery > 0) discovered.add(r.user_id);
      }
    }
    return { capped, discovered };
  }

  /**
   * Résout qui reçoit quoi pour un groupe d'éléments d'une même église, puis crée une campagne par
   * lot de destinataires ayant exactement les mêmes éléments (un fidèle ne reçoit jamais deux
   * fois la même publication, même s'il suit l'église ET le pasteur).
   */
  async dispatch(items: AutoItem[], now = new Date()): Promise<number> {
    // Fidèle → éléments qui le concernent
    const matched = new Map<string, Set<string>>();
    for (const item of items) {
      for (const userId of await this.followersOf(item)) {
        const set = matched.get(userId) ?? new Set<string>();
        set.add(item.id);
        matched.set(userId, set);
      }
    }
    const top = await this.topTargets();
    const discoverable = items.filter(
      (i) =>
        top.orgs.has(i.organizationId) ||
        (i.preacherId !== null && top.preachers.has(i.preacherId)),
    );
    let discovery: string[] = [];
    if (discoverable.length) discovery = await this.discoveryUsers(new Set());

    const everyone = [...new Set([...matched.keys(), ...discovery])];
    if (everyone.length === 0) return 0;
    const { capped, discovered } = await this.blockedUsers(everyone, now);

    // Abonnés : un lot par combinaison d'éléments
    const buckets = new Map<string, { itemIds: string[]; users: string[] }>();
    for (const [userId, set] of matched) {
      if (capped.has(userId)) continue;
      const itemIds = [...set].sort();
      const key = itemIds.join('|');
      const bucket = buckets.get(key) ?? { itemIds, users: [] };
      bucket.users.push(userId);
      buckets.set(key, bucket);
    }
    let created = 0;
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const bucket of buckets.values()) {
      const subset = bucket.itemIds.map((id) => byId.get(id)!);
      created += await this.createCampaign(
        PushCampaignKind.AUTO,
        subset,
        bucket.users,
        now,
      );
    }
    // Découverte : au plus une par fidèle et par jour, jamais pour un abonné
    const discoveryUsers = discovery.filter(
      (id) => !matched.has(id) && !capped.has(id) && !discovered.has(id),
    );
    if (discoverable.length && discoveryUsers.length) {
      created += await this.createCampaign(
        PushCampaignKind.AUTO_DISCOVERY,
        discoverable,
        discoveryUsers,
        now,
      );
    }
    return created;
  }

  /** Crée la campagne automatique et fige ses envois (le PushWorker les remet à FCM par lots). */
  private async createCampaign(
    kind: PushCampaignKind,
    items: AutoItem[],
    userIds: string[],
    now: Date,
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    const texts = buildTexts(items);
    const campaign = await this.prisma.pushCampaign.create({
      data: {
        kind,
        title: texts.title,
        body: texts.body,
        titleEn: texts.titleEn,
        bodyEn: texts.bodyEn,
        route: buildRoute(items),
        dataType: items[0].type,
        filters: {
          mode: 'auto',
          type: items[0].type,
          itemIds: items.map((i) => i.id),
        },
        // Envoi immédiat par le worker ; materializedAt est posé quand tous les envois sont créés
        status: 'SENDING',
        startedAt: now,
      },
    });
    let devices = 0;
    const recipients = new Set<string>();
    for (let i = 0; i < userIds.length; i += PAGE) {
      const rows = await this.prisma.pushDevice.findMany({
        where: { userId: { in: userIds.slice(i, i + PAGE) } },
        select: { userId: true, token: true, locale: true },
      });
      if (rows.length === 0) continue;
      await this.prisma.pushDelivery.createMany({
        data: rows.map((d) => ({
          campaignId: campaign.id,
          userId: d.userId,
          token: d.token,
          locale: d.locale,
        })),
        skipDuplicates: true,
      });
      devices += rows.length;
      rows.forEach((r) => recipients.add(r.userId));
    }
    await this.prisma.pushCampaign.update({
      where: { id: campaign.id },
      data: {
        materializedAt: new Date(),
        deviceCount: devices,
        recipientCount: recipients.size,
        ...(devices === 0
          ? { status: 'DONE' as const, finishedAt: new Date() }
          : {}),
      },
    });
    return 1;
  }

  /** Refermer une campagne automatique dont la constitution a été interrompue. */
  private async closeStale(now: Date) {
    await this.prisma.pushCampaign.updateMany({
      where: {
        kind: { not: PushCampaignKind.MANUAL },
        status: 'SENDING',
        materializedAt: null,
        createdAt: { lt: new Date(now.getTime() - STALE_BUILD_MS) },
      },
      data: { materializedAt: now },
    });
  }
}

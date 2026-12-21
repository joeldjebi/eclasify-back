import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import { PushCampaignKind, TestimonyStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';
import {
  COMPANION_TYPES,
  CompanionCandidate,
  CompanionType,
  DEFAULT_TIMEZONE,
  TypeStats,
  companionRoute,
  companionTexts,
  dailyRandom,
  isDue,
  localClock,
  pickWeighted,
} from './push-companion.rules';

const DAY_MS = 86_400_000;
/** Une passe toutes les 5 minutes au plus (la file push tourne toutes les 30 s). */
const SCAN_EVERY_MS = 5 * 60_000;
const PAGE = 1000;
/** Fenêtre des écoutes et des témoignages pris en compte. */
const WINDOW_MS = 7 * DAY_MS;
/** Un message n'est « le plus écouté » qu'à partir de ce nombre d'écoutes sur 7 jours. */
const POPULAR_MIN_LISTENS = 3;
/** Ouvertures prises en compte pour favoriser les types que le fidèle ouvre. */
const STATS_WINDOW_MS = 60 * DAY_MS;

/** Fidèle joignable, avec son fuseau et ses types coupés. */
interface Reachable {
  id: string;
  timeZone: string;
  muted: Set<string>;
}

/**
 * Notifications d'accompagnement envoyées par le serveur, sans action du Super Admin :
 * - « Le plus écouté cette semaine à {église} » : église ou serviteur suivi, message pas encore écouté ;
 * - « Ce message a touché des vies » : nouveaux témoignages publiés sur un message écouté jusqu'au bout.
 *
 * Garde-fous : jours impairs seulement (les jours pairs sont ceux de l'app), à une heure tirée au
 * hasard dans une plage calme du fuseau du fidèle, une par jour, `PUSH_COMPANION_MAX_PER_WEEK`
 * par semaine, jamais deux fois le même message, rien après une notification de publication dans
 * les 24 h, et chaque type peut être coupé par le fidèle. Les types qu'il ouvre le plus sont favorisés.
 */
@Injectable()
export class PushCompanionService {
  private readonly logger = new Logger('PushCompanion');
  private lastScan = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get enabled(): boolean {
    const flag = this.config.get('PUSH_COMPANION_ENABLED', { infer: true });
    if (flag !== undefined) return flag;
    return this.config.get('NODE_ENV', { infer: true }) !== NodeEnv.Test;
  }

  /** Une passe (au plus toutes les 5 min, sauf [force]). Renvoie le nombre de fidèles notifiés. */
  async scan(now = new Date(), force = false): Promise<number> {
    if (!this.enabled) return 0;
    if (!force && now.getTime() - this.lastScan < SCAN_EVERY_MS) return 0;
    this.lastScan = now.getTime();
    let sent = 0;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.reachable(cursor);
      if (page.length === 0) break;
      cursor = page[page.length - 1].id;
      const due = page.filter((u) => isDue(u.id, now, u.timeZone));
      if (due.length) sent += await this.serve(due, now);
      if (page.length < PAGE) break;
    }
    return sent;
  }

  /** Fidèles actifs, notifications acceptées, au moins un appareil (par pages, triés par id). */
  private async reachable(cursor?: string): Promise<Reachable[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        pushEnabled: true,
        pushDevices: { some: {} },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      select: {
        id: true,
        pushCompanionMuted: true,
        country: { select: { timezone: true } },
      },
      orderBy: { id: 'asc' },
      take: PAGE,
    });
    return rows.map((r) => ({
      id: r.id,
      timeZone: r.country?.timezone || DEFAULT_TIMEZONE,
      muted: new Set(r.pushCompanionMuted),
    }));
  }

  /** Choisit puis envoie la notification du jour de chaque fidèle [due]. */
  async serve(due: Reachable[], now: Date): Promise<number> {
    const ids = due.map((u) => u.id);
    const blocked = await this.blocked(ids, now);
    const users = due.filter((u) => !blocked.has(u.id));
    if (users.length === 0) return 0;
    const userIds = users.map((u) => u.id);

    const [alreadySent, stats, popular, testimony] = await Promise.all([
      this.sentContents(userIds),
      this.openStats(userIds, now),
      this.popularCandidates(users, now),
      this.testimonyCandidates(users, now),
    ]);

    // Fidèle → contenu choisi
    const picks: { user: Reachable; date: string; pick: CompanionCandidate }[] =
      [];
    for (const user of users) {
      const seen = alreadySent.get(user.id) ?? new Set<string>();
      const candidates = [
        ...(popular.get(user.id) ?? []),
        ...(testimony.get(user.id) ?? []),
      ].filter((c) => !user.muted.has(c.type) && !seen.has(c.teachingId));
      // Un seul candidat par type (le premier, déjà classé) : le tirage porte sur le type
      const byType = COMPANION_TYPES.map((t) =>
        candidates.find((c) => c.type === t),
      ).filter((c): c is CompanionCandidate => !!c);
      const { date } = localClock(now, user.timeZone);
      const pick = pickWeighted(
        byType,
        stats.get(user.id) ?? {},
        dailyRandom(user.id, date),
      );
      if (pick) picks.push({ user, date, pick });
    }
    if (picks.length === 0) return 0;

    // Prise atomique : un seul envoi par fidèle et par jour, même avec plusieurs serveurs
    const claimed = await this.claim(picks);
    const groups = new Map<
      string,
      { pick: CompanionCandidate; users: string[] }
    >();
    for (const p of picks) {
      if (!claimed.has(p.user.id)) continue;
      const key = `${p.pick.type}|${p.pick.teachingId}|${p.pick.count ?? ''}|${p.pick.church ?? ''}`;
      const g = groups.get(key) ?? { pick: p.pick, users: [] };
      g.users.push(p.user.id);
      groups.set(key, g);
    }
    let sent = 0;
    for (const g of groups.values()) {
      sent += await this.createCampaign(g.pick, g.users, now);
    }
    return sent;
  }

  /**
   * Fidèles à laisser tranquilles aujourd'hui : notification automatique (publication, direct,
   * accompagnement) dans les 24 h, ou plafond de la semaine atteint.
   */
  private async blocked(userIds: string[], now: Date): Promise<Set<string>> {
    const maxPerWeek = this.config.get('PUSH_COMPANION_MAX_PER_WEEK', {
      infer: true,
    });
    const blocked = new Set<string>();
    const recent = await this.prisma.pushDelivery.findMany({
      where: {
        userId: { in: userIds },
        createdAt: { gte: new Date(now.getTime() - DAY_MS) },
        status: { not: 'FAILED' },
        campaign: { kind: { not: PushCampaignKind.MANUAL } },
      },
      select: { userId: true },
      distinct: ['userId'],
    });
    recent.forEach((r) => blocked.add(r.userId));
    const week = await this.prisma.pushCompanionSend.groupBy({
      by: ['userId'],
      where: {
        userId: { in: userIds },
        createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) },
      },
      _count: { _all: true },
    });
    for (const w of week) {
      if (w._count._all >= maxPerWeek) blocked.add(w.userId);
    }
    return blocked;
  }

  /** Messages déjà annoncés à chaque fidèle (jamais deux fois le même). */
  private async sentContents(
    userIds: string[],
  ): Promise<Map<string, Set<string>>> {
    const rows = await this.prisma.pushCompanionSend.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, contentId: true },
    });
    const map = new Map<string, Set<string>>();
    for (const r of rows) {
      const set = map.get(r.userId) ?? new Set<string>();
      set.add(r.contentId);
      map.set(r.userId, set);
    }
    return map;
  }

  /** Envois et ouvertures par type sur 60 jours, pour chaque fidèle. */
  private async openStats(
    userIds: string[],
    now: Date,
  ): Promise<Map<string, Partial<Record<CompanionType, TypeStats>>>> {
    const sends = await this.prisma.pushCompanionSend.findMany({
      where: {
        userId: { in: userIds },
        createdAt: { gte: new Date(now.getTime() - STATS_WINDOW_MS) },
        campaignId: { not: null },
      },
      select: { userId: true, type: true, campaignId: true },
    });
    const opens = sends.length
      ? await this.prisma.pushCampaignOpen.findMany({
          where: {
            userId: { in: userIds },
            campaignId: { in: sends.map((s) => s.campaignId!) },
          },
          select: { userId: true, campaignId: true },
        })
      : [];
    const opened = new Set(opens.map((o) => `${o.userId}|${o.campaignId}`));
    const map = new Map<string, Partial<Record<CompanionType, TypeStats>>>();
    for (const s of sends) {
      const type = s.type as CompanionType;
      const byType = map.get(s.userId) ?? {};
      const st = byType[type] ?? { sent: 0, opened: 0 };
      st.sent += 1;
      if (opened.has(`${s.userId}|${s.campaignId}`)) st.opened += 1;
      byType[type] = st;
      map.set(s.userId, byType);
    }
    return map;
  }

  /**
   * « Le plus écouté cette semaine » : pour chaque église ou chaîne de serviteur suivie, ses
   * messages les plus écoutés sur 7 jours (3 écoutes au moins), sans ceux que le fidèle a déjà écoutés.
   */
  private async popularCandidates(
    users: Reachable[],
    now: Date,
  ): Promise<Map<string, CompanionCandidate[]>> {
    const result = new Map<string, CompanionCandidate[]>();
    const userIds = users.map((u) => u.id);
    const since = new Date(now.getTime() - WINDOW_MS);
    const top = await this.prisma.listen.groupBy({
      by: ['teachingId'],
      where: { createdAt: { gte: since }, teaching: visibleTeaching() },
      _count: { _all: true },
      orderBy: { _count: { teachingId: 'desc' } },
      take: 500,
    });
    const counts = new Map(
      top
        .filter((t) => t._count._all >= POPULAR_MIN_LISTENS)
        .map((t) => [t.teachingId, t._count._all]),
    );
    if (counts.size === 0) return result;
    const teachings = await this.prisma.teaching.findMany({
      where: { id: { in: [...counts.keys()] } },
      select: {
        id: true,
        title: true,
        branch: {
          select: {
            organizationId: true,
            organization: { select: { name: true } },
          },
        },
      },
    });
    // Église → ses messages, du plus écouté au moins écouté
    const byOrg = new Map<string, typeof teachings>();
    for (const t of teachings) {
      const list = byOrg.get(t.branch.organizationId) ?? [];
      list.push(t);
      byOrg.set(t.branch.organizationId, list);
    }
    for (const list of byOrg.values()) {
      list.sort((a, b) => counts.get(b.id)! - counts.get(a.id)!);
    }

    // Ce que suit chaque fidèle : églises, branches et chaînes de serviteurs
    const [follows, servantFollows, played] = await Promise.all([
      this.prisma.follow.findMany({
        where: {
          userId: { in: userIds },
          OR: [{ organizationId: { not: null } }, { branchId: { not: null } }],
        },
        select: {
          userId: true,
          organizationId: true,
          branch: { select: { organizationId: true } },
        },
      }),
      this.prisma.servantFollow.findMany({
        where: { userId: { in: userIds } },
        select: {
          userId: true,
          servant: { select: { channelOrganizationId: true } },
        },
      }),
      this.prisma.playbackProgress.findMany({
        where: {
          userId: { in: userIds },
          teachingId: { in: [...counts.keys()] },
        },
        select: { userId: true, teachingId: true },
      }),
    ]);
    const followed = new Map<string, Set<string>>();
    const add = (userId: string, orgId: string | null | undefined) => {
      if (!orgId) return;
      const set = followed.get(userId) ?? new Set<string>();
      set.add(orgId);
      followed.set(userId, set);
    };
    follows.forEach((f) =>
      add(f.userId, f.organizationId ?? f.branch?.organizationId),
    );
    servantFollows.forEach((f) =>
      add(f.userId, f.servant.channelOrganizationId),
    );
    const heard = new Set(played.map((p) => `${p.userId}|${p.teachingId}`));

    for (const user of users) {
      const orgs = followed.get(user.id);
      if (!orgs) continue;
      const options: CompanionCandidate[] = [];
      for (const orgId of orgs) {
        for (const t of byOrg.get(orgId) ?? []) {
          if (heard.has(`${user.id}|${t.id}`)) continue;
          options.push({
            type: 'popular',
            teachingId: t.id,
            title: t.title,
            church: t.branch.organization.name,
          });
          break; // le plus écouté de cette église, pas encore écouté
        }
      }
      // Plusieurs églises : laquelle est tirée au hasard (stable dans la journée)
      if (options.length) {
        const { date } = localClock(now, user.timeZone);
        const i = Math.floor(
          dailyRandom(`${user.id}:popular`, date) * options.length,
        );
        result.set(user.id, [options[i], ...options.filter((_, j) => j !== i)]);
      }
    }
    return result;
  }

  /**
   * « Ce message a touché des vies » : témoignages publiés cette semaine (par d'autres fidèles) sur
   * un message que le fidèle a écouté jusqu'au bout.
   */
  private async testimonyCandidates(
    users: Reachable[],
    now: Date,
  ): Promise<Map<string, CompanionCandidate[]>> {
    const result = new Map<string, CompanionCandidate[]>();
    const since = new Date(now.getTime() - WINDOW_MS);
    const testimonies = await this.prisma.testimony.findMany({
      where: {
        status: TestimonyStatus.APPROVED,
        hiddenAt: null,
        moderatedAt: { gte: since },
        teaching: visibleTeaching(),
      },
      select: { teachingId: true, userId: true },
    });
    if (testimonies.length === 0) return result;
    const authors = new Map<string, string[]>();
    for (const t of testimonies) {
      authors.set(t.teachingId, [
        ...(authors.get(t.teachingId) ?? []),
        t.userId,
      ]);
    }
    const userIds = users.map((u) => u.id);
    const listened = await this.prisma.playbackProgress.findMany({
      where: {
        userId: { in: userIds },
        teachingId: { in: [...authors.keys()] },
        completed: true,
      },
      select: {
        userId: true,
        teachingId: true,
        teaching: { select: { title: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    for (const p of listened) {
      // Seulement les témoignages des autres
      const count = (authors.get(p.teachingId) ?? []).filter(
        (a) => a !== p.userId,
      ).length;
      if (count === 0) continue;
      const list = result.get(p.userId) ?? [];
      list.push({
        type: 'testimony',
        teachingId: p.teachingId,
        title: p.teaching.title,
        count,
      });
      result.set(p.userId, list);
    }
    return result;
  }

  /**
   * Réserve l'envoi du jour (une ligne par fidèle et par date locale) ; renvoie les fidèles
   * réellement réservés (un autre serveur a pu passer avant).
   */
  private async claim(
    picks: { user: Reachable; date: string; pick: CompanionCandidate }[],
  ): Promise<Set<string>> {
    const claimed = new Set<string>();
    for (const p of picks) {
      try {
        await this.prisma.pushCompanionSend.create({
          data: {
            userId: p.user.id,
            localDate: p.date,
            type: p.pick.type,
            contentId: p.pick.teachingId,
          },
        });
        claimed.add(p.user.id);
      } catch (error) {
        // Déjà réservé pour ce jour (contrainte unique) : rien à faire
        if ((error as { code?: string }).code !== 'P2002') {
          this.logger.warn(`Réservation impossible : ${String(error)}`);
        }
      }
    }
    return claimed;
  }

  /** Crée la campagne du lot et ses envois (le PushWorker les remet à FCM). */
  private async createCampaign(
    pick: CompanionCandidate,
    userIds: string[],
    now: Date,
  ): Promise<number> {
    const texts = companionTexts(pick);
    const devices = await this.prisma.pushDevice.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, token: true, locale: true },
    });
    const campaign = await this.prisma.pushCampaign.create({
      data: {
        kind: PushCampaignKind.COMPANION,
        title: texts.title,
        body: texts.body,
        titleEn: texts.titleEn,
        bodyEn: texts.bodyEn,
        route: companionRoute(pick),
        dataType: 'companion',
        filters: {
          mode: 'companion',
          type: pick.type,
          teachingId: pick.teachingId,
        },
        status: devices.length ? 'SENDING' : 'DONE',
        startedAt: now,
        materializedAt: now,
        finishedAt: devices.length ? null : now,
        deviceCount: devices.length,
        recipientCount: new Set(devices.map((d) => d.userId)).size,
      },
    });
    if (devices.length) {
      await this.prisma.pushDelivery.createMany({
        data: devices.map((d) => ({
          campaignId: campaign.id,
          userId: d.userId,
          token: d.token,
          locale: d.locale,
        })),
        skipDuplicates: true,
      });
    }
    await this.prisma.pushCompanionSend.updateMany({
      where: {
        userId: { in: userIds },
        contentId: pick.teachingId,
        campaignId: null,
      },
      data: { campaignId: campaign.id },
    });
    return userIds.length;
  }
}

import { BadRequestException, Injectable } from '@nestjs/common';
import { PushCampaignKind } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CompanionAppStatsDto } from './push.dto';
import { COMPANION_TYPES, dayNumber } from './push-companion.rules';

const DAY_MS = 86_400_000;

/** Types programmés par l'app mobile (notifications locales). */
export const COMPANION_APP_TYPES = ['resume', 'needs'] as const;

/** Un compteur reçu au plus ce nombre de jours après sa date (téléphone longtemps hors ligne). */
export const APP_STATS_MAX_AGE_DAYS = 30;

/** Ligne du tableau de la console : une par type de suggestion. */
export interface CompanionTypeStat {
  type: string;
  source: 'server' | 'app';
  sent: number;
  opened: number;
  /** Taux d'ouverture, de 0 à 1 (null sans envoi) */
  rate: number | null;
}

/**
 * Mesure des notifications d'accompagnement : celles du serveur (envois et ouvertures par fidèle)
 * et celles de l'app (compteurs anonymes par jour, type et plateforme, sans compte ni contenu).
 */
@Injectable()
export class PushCompanionStatsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Compteurs envoyés par un téléphone ; ajoutés à ceux du jour. */
  async recordApp(dto: CompanionAppStatsDto, now = new Date()) {
    const today = dayNumber(now.toISOString().slice(0, 10));
    const rows = new Map<
      string,
      { day: string; type: string; sent: number; opened: number }
    >();
    for (const item of dto.items) {
      // Date locale du téléphone : un jour d'avance toléré (fuseaux), 30 jours de retard au plus
      const n = dayNumber(item.date);
      if (
        !Number.isFinite(n) ||
        n > today + 1 ||
        n < today - APP_STATS_MAX_AGE_DAYS
      )
        continue;
      const key = `${item.date}|${item.type}`;
      const row = rows.get(key) ?? {
        day: item.date,
        type: item.type,
        sent: 0,
        opened: 0,
      };
      row.sent += item.sent;
      row.opened += item.opened;
      rows.set(key, row);
    }
    if (rows.size === 0 && dto.items.length > 0)
      throw new BadRequestException('Dates hors de la période acceptée.');
    for (const r of rows.values()) {
      if (r.sent === 0 && r.opened === 0) continue;
      await this.prisma.pushCompanionAppStat.upsert({
        where: {
          day_type_platform: {
            day: r.day,
            type: r.type,
            platform: dto.platform,
          },
        },
        create: {
          day: r.day,
          type: r.type,
          platform: dto.platform,
          sent: r.sent,
          opened: r.opened,
        },
        update: {
          sent: { increment: r.sent },
          opened: { increment: r.opened },
        },
      });
    }
    return { recorded: rows.size };
  }

  /** Tableau de la console : envois et ouvertures par type sur les [days] derniers jours. */
  async summary(
    days: number,
    now = new Date(),
  ): Promise<{ days: number; types: CompanionTypeStat[] }> {
    const since = new Date(now.getTime() - days * DAY_MS);
    const sinceDay = since.toISOString().slice(0, 10);

    // Serveur : un envoi = une ligne push_companion_sends ; ouvert = ouverture de sa campagne par ce fidèle
    const sends = await this.prisma.pushCompanionSend.findMany({
      where: { createdAt: { gte: since }, campaignId: { not: null } },
      select: { userId: true, type: true, campaignId: true },
    });
    const opens = sends.length
      ? await this.prisma.pushCampaignOpen.findMany({
          where: {
            campaignId: { in: [...new Set(sends.map((s) => s.campaignId!))] },
            campaign: { kind: PushCampaignKind.COMPANION },
          },
          select: { campaignId: true, userId: true },
        })
      : [];
    const opened = new Set(opens.map((o) => `${o.campaignId}|${o.userId}`));
    const server = new Map<string, { sent: number; opened: number }>(
      COMPANION_TYPES.map((t) => [t, { sent: 0, opened: 0 }]),
    );
    for (const s of sends) {
      const row = server.get(s.type);
      if (!row) continue;
      row.sent++;
      if (opened.has(`${s.campaignId}|${s.userId}`)) row.opened++;
    }

    // App : somme des compteurs
    const app = await this.prisma.pushCompanionAppStat.groupBy({
      by: ['type'],
      where: { day: { gte: sinceDay } },
      _sum: { sent: true, opened: true },
    });
    const appByType = new Map(
      app.map((a) => [
        a.type,
        { sent: a._sum.sent ?? 0, opened: a._sum.opened ?? 0 },
      ]),
    );

    const line = (
      type: string,
      source: 'server' | 'app',
      v?: { sent: number; opened: number },
    ): CompanionTypeStat => {
      const sent = v?.sent ?? 0;
      const op = Math.min(v?.opened ?? 0, sent);
      return {
        type,
        source,
        sent,
        opened: op,
        rate: sent > 0 ? op / sent : null,
      };
    };
    return {
      days,
      types: [
        ...COMPANION_TYPES.map((t) => line(t, 'server', server.get(t))),
        ...COMPANION_APP_TYPES.map((t) => line(t, 'app', appByType.get(t))),
      ],
    };
  }

  /**
   * Dernière notification de publication (message publié, direct) reçue par ce fidèle : l'app ne
   * programme pas de suggestion dans les 24 h qui suivent.
   */
  async lastPublicationAt(userId: string): Promise<Date | null> {
    const last = await this.prisma.pushDelivery.findFirst({
      where: {
        userId,
        status: { not: 'FAILED' },
        campaign: {
          kind: {
            in: [PushCampaignKind.AUTO, PushCampaignKind.AUTO_DISCOVERY],
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    return last?.createdAt ?? null;
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { isAppLanguage } from '../common/i18n/language';
import { PrismaService } from '../prisma/prisma.service';
import { PushPreferenceDto, RegisterDeviceDto } from './push.dto';
import { COMPANION_TYPES } from './push-companion.rules';
import { PushCompanionStatsService } from './push-companion-stats.service';

/** Appareils conservés par fidèle (les plus anciens sont retirés). */
export const MAX_DEVICES_PER_USER = 10;

@Injectable()
export class PushService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companionStats: PushCompanionStatsService,
  ) {}

  /**
   * Enregistre (ou rafraîchit) un appareil. Idempotent par jeton : un jeton déjà connu change de
   * propriétaire s'il est présenté par un autre fidèle (appareil prêté, compte changé).
   */
  async registerDevice(userId: string, dto: RegisterDeviceDto) {
    const tag = dto.locale?.split(/[-_]/)[0].toLowerCase();
    const locale = isAppLanguage(tag) ? tag : null;
    const data = {
      userId,
      platform:
        dto.platform === 'ios' ? ('IOS' as const) : ('ANDROID' as const),
      locale,
      appVersion: dto.appVersion ?? null,
      lastSeenAt: new Date(),
    };
    const device = await this.prisma.pushDevice.upsert({
      where: { token: dto.token },
      create: { token: dto.token, ...data },
      update: data,
      select: { id: true, platform: true, locale: true, appVersion: true },
    });
    const extra = await this.prisma.pushDevice.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_DEVICES_PER_USER,
      select: { id: true },
    });
    if (extra.length) {
      await this.prisma.pushDevice.deleteMany({
        where: { id: { in: extra.map((d) => d.id) } },
      });
    }
    return device;
  }

  /** Retire l'appareil du fidèle (déconnexion). Sans effet si le jeton n'est pas le sien. */
  async removeDevice(userId: string, token: string) {
    await this.prisma.pushDevice.deleteMany({ where: { token, userId } });
  }

  /** « Recevoir les notifications » et, type par type, les notifications d'accompagnement. */
  async preference(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { pushEnabled: true, pushCompanionMuted: true },
    });
    const last = await this.companionStats.lastPublicationAt(userId);
    return {
      ...preferenceOf(user.pushEnabled, user.pushCompanionMuted),
      // L'app ne programme pas de suggestion dans les 24 h qui suivent
      lastPublicationAt: last?.toISOString() ?? null,
    };
  }

  async setPreference(userId: string, dto: PushPreferenceDto) {
    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { pushCompanionMuted: true },
    });
    const muted = new Set(current.pushCompanionMuted);
    for (const type of COMPANION_TYPES) {
      const on = dto.companion?.[type];
      if (on === true) muted.delete(type);
      if (on === false) muted.add(type);
    }
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.enabled !== undefined ? { pushEnabled: dto.enabled } : {}),
        pushCompanionMuted: [...muted].sort(),
      },
      select: { pushEnabled: true, pushCompanionMuted: true },
    });
    return preferenceOf(user.pushEnabled, user.pushCompanionMuted);
  }

  /** Ouverture d'une notification : comptée une seule fois par fidèle et par campagne. */
  async recordOpen(userId: string, campaignId: string) {
    const campaign = await this.prisma.pushCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    if (!campaign) throw new NotFoundException('Notification introuvable.');
    const created = await this.prisma.pushCampaignOpen.createMany({
      data: [{ campaignId, userId }],
      skipDuplicates: true,
    });
    if (created.count > 0) {
      await this.prisma.pushCampaign.update({
        where: { id: campaignId },
        data: { openedCount: { increment: 1 } },
      });
    }
    return { recorded: created.count > 0 };
  }
}

/** Réponse de GET / PUT me/push. */
export function preferenceOf(enabled: boolean, muted: string[]) {
  return {
    enabled,
    companion: Object.fromEntries(
      COMPANION_TYPES.map((t) => [t, !muted.includes(t)]),
    ) as Record<(typeof COMPANION_TYPES)[number], boolean>,
  };
}

import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Critères d'audience d'une campagne push (validés par le DTO du Super Admin). */
export interface PushAudience {
  /** all : tous les fidèles ; group : critères combinés (ET) ; users : fidèles choisis */
  mode: 'all' | 'group' | 'users';
  /** group : codes ISO des pays des fidèles */
  countries?: string[];
  /** group : villes des églises (branches) suivies par le fidèle */
  cities?: string[];
  /** group : abonnés de ces ministères (organisation suivie ou l'une de ses branches) */
  organizationIds?: string[];
  /** group : abonnés de ces églises et de leurs branches */
  branchIds?: string[];
  /** group : actif (appareil vu) ou inactif depuis `days` jours */
  activity?: { state: 'active' | 'inactive'; days: number };
  /** group : plateformes */
  platforms?: ('IOS' | 'ANDROID')[];
  /** users : identifiants des fidèles */
  userIds?: string[];
}

export interface AudienceOptions {
  /** Langue du message : ne garde que les appareils réglés dans cette langue */
  lang?: string | null;
}

export interface AudienceCounts {
  recipients: number;
  devices: number;
}

/** Résolution d'une audience en appareils (jamais de fidèle sans appareil, ni suspendu, ni opposé aux push). */
@Injectable()
export class PushAudienceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Branches données et toutes leurs descendantes (l'arbre est parcouru niveau par niveau). */
  async withDescendants(branchIds: string[]): Promise<string[]> {
    const all = new Set(branchIds);
    let frontier = [...all];
    while (frontier.length) {
      const children = await this.prisma.branch.findMany({
        where: { parentId: { in: frontier }, id: { notIn: [...all] } },
        select: { id: true },
      });
      frontier = children.map((c) => c.id);
      frontier.forEach((id) => all.add(id));
    }
    return [...all];
  }

  async where(
    audience: PushAudience,
    options: AudienceOptions = {},
  ): Promise<Prisma.PushDeviceWhereInput> {
    const user: Prisma.UserWhereInput = {
      status: 'ACTIVE',
      deletedAt: null,
      pushEnabled: true,
    };
    const and: Prisma.UserWhereInput[] = [];
    const device: Prisma.PushDeviceWhereInput = {};

    if (audience.mode === 'users') {
      user.id = { in: audience.userIds ?? [] };
    } else if (audience.mode === 'group') {
      if (audience.countries?.length) {
        user.country = {
          iso2: { in: audience.countries.map((c) => c.toUpperCase()) },
        };
      }
      if (audience.platforms?.length) {
        device.platform = { in: audience.platforms };
      }
      if (audience.organizationIds?.length) {
        const branches = await this.prisma.branch.findMany({
          where: { organizationId: { in: audience.organizationIds } },
          select: { id: true },
        });
        and.push({
          follows: {
            some: {
              OR: [
                { organizationId: { in: audience.organizationIds } },
                { branchId: { in: branches.map((b) => b.id) } },
              ],
            },
          },
        });
      }
      if (audience.branchIds?.length) {
        const branches = await this.withDescendants(audience.branchIds);
        and.push({ follows: { some: { branchId: { in: branches } } } });
      }
      if (audience.cities?.length) {
        const branches = await this.prisma.branch.findMany({
          where: {
            OR: audience.cities.map((city) => ({
              city: { equals: city, mode: 'insensitive' as const },
            })),
          },
          select: { id: true },
        });
        and.push({
          follows: { some: { branchId: { in: branches.map((b) => b.id) } } },
        });
      }
      if (audience.activity) {
        const cutoff = new Date(
          Date.now() - audience.activity.days * 86_400_000,
        );
        if (audience.activity.state === 'active') {
          device.lastSeenAt = { gte: cutoff };
        } else {
          // Inactif : aucun de ses appareils n'a été vu depuis la date limite
          and.push({ pushDevices: { none: { lastSeenAt: { gte: cutoff } } } });
        }
      }
    }
    if (and.length) user.AND = and;

    const lang = options.lang;
    const languageFilter: Prisma.PushDeviceWhereInput = lang
      ? lang === 'fr'
        ? { OR: [{ locale: 'fr' }, { locale: null }] }
        : { locale: lang }
      : {};
    return { ...device, ...languageFilter, user };
  }

  async count(
    audience: PushAudience,
    options: AudienceOptions = {},
  ): Promise<AudienceCounts> {
    const where = await this.where(audience, options);
    const [devices, recipients] = await Promise.all([
      this.prisma.pushDevice.count({ where }),
      this.prisma.pushDevice
        .findMany({ where, distinct: ['userId'], select: { userId: true } })
        .then((rows) => rows.length),
    ]);
    return { recipients, devices };
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { Env } from '../config/env.validation';
import { utcDay, VisitorHasher } from '../engagement/visitor-hasher';
import { Prisma, ShareChannel } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogService,
  visibleSeries,
  visibleTeaching,
} from '../teachings/catalog.service';

const CODE_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CODE_LENGTH = 8;

/** Format d'un code de partage (évite toute requête pour un code manifestement faux). */
export const SHARE_CODE_PATTERN = /^[A-Za-z0-9]{6,16}$/;

/**
 * Robots d'aperçu (WhatsApp, Facebook, Telegram…) : ils lisent la page pour fabriquer
 * l'aperçu, mais ce ne sont pas des ouvertures par une personne.
 */
const BOT_UA =
  /bot|crawl|spider|slurp|facebookexternalhit|facebookcatalog|whatsapp|telegram|twitter|slack|discord|linkedin|skype|preview|embedly|pinterest|vkshare|headless|curl|wget|python-requests/i;

export const isBotUserAgent = (ua: string | undefined) =>
  !ua || BOT_UA.test(ua);

export type Visitor = {
  userId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
  userAgent?: string;
};

function randomCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

/**
 * Liens de partage suivis. Un partage ne compte dans les classements que lorsqu'il est
 * ouvert par quelqu'un d'autre que son auteur (autre compte, appareil ou adresse IP).
 * Aucune adresse IP ni identifiant d'appareil n'est stocké en clair.
 */
@Injectable()
export class SharesService {
  private readonly shareBaseUrl: string;
  readonly deepLinkBase: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: VisitorHasher,
    private readonly catalog: CatalogService,
    config: ConfigService<Env, true>,
  ) {
    const configured = config.get('PUBLIC_SHARE_BASE_URL', { infer: true });
    this.shareBaseUrl = (
      configured ?? `${config.get('PUBLIC_API_URL', { infer: true })}/s`
    ).replace(/\/+$/, '');
    this.deepLinkBase = config
      .get('APP_DEEP_LINK_BASE', { infer: true })
      .replace(/\/+$/, '');
  }

  shareUrl(code: string) {
    return `${this.shareBaseUrl}/${code}`;
  }

  deepLink(teachingId: string) {
    return `${this.deepLinkBase}/t/${teachingId}`;
  }

  deepLinkSeries(seriesId: string) {
    return `${this.deepLinkBase}/series/${seriesId}`;
  }

  /** Crée un lien de partage pour un enseignement visible. */
  async create(teachingId: string, who: Visitor, channel?: ShareChannel) {
    const visible = await this.prisma.teaching.count({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
    });
    if (!visible) throw new NotFoundException('Enseignement introuvable.');
    const share = await this.insertShare({ teachingId }, who, channel);
    return {
      ...share,
      teachingId,
      url: this.shareUrl(share.code),
      deepLink: this.deepLink(teachingId),
    };
  }

  /** Crée un lien de partage pour une série ou un podcast visible. */
  async createForSeries(
    seriesId: string,
    who: Visitor,
    channel?: ShareChannel,
  ) {
    const visible = await this.prisma.series.count({
      where: { AND: [visibleSeries(), { id: seriesId }] },
    });
    if (!visible) throw new NotFoundException('Série introuvable.');
    const share = await this.insertShare({ seriesId }, who, channel);
    return {
      ...share,
      seriesId,
      url: this.shareUrl(share.code),
      deepLink: this.deepLinkSeries(seriesId),
    };
  }

  private async insertShare(
    target: { teachingId: string } | { seriesId: string },
    who: Visitor,
    channel?: ShareChannel,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.share.create({
          data: {
            code: randomCode(),
            ...target,
            userId: who.userId ?? null,
            deviceHash: this.hasher.device(who.deviceId),
            ipHash: this.hasher.ip(who.ip),
            channel: channel ?? null,
          },
          select: { code: true, channel: true, createdAt: true },
        });
      } catch (error) {
        // Collision de code (très improbable) : on réessaie
        const collision =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!collision || attempt >= 4) throw error;
      }
    }
  }

  /** Lien de partage d'un enseignement ou d'une série encore visible, ou null. */
  private async findVisible(code: string) {
    if (!SHARE_CODE_PATTERN.test(code)) return null;
    return this.prisma.share.findFirst({
      where: {
        code,
        OR: [{ teaching: visibleTeaching() }, { series: visibleSeries() }],
      },
      select: {
        id: true,
        teachingId: true,
        seriesId: true,
        userId: true,
        deviceHash: true,
        ipHash: true,
      },
    });
  }

  /**
   * Enregistre l'ouverture d'un lien : une par visiteur, par lien et par jour.
   * Les robots d'aperçu sont ignorés ; l'auteur du partage est reconnu (selfOpen).
   */
  private async recordOpen(
    share: NonNullable<Awaited<ReturnType<SharesService['findVisible']>>>,
    who: Visitor,
  ) {
    if (isBotUserAgent(who.userAgent)) return;
    const deviceHash = this.hasher.device(who.deviceId);
    const ipHash = this.hasher.ip(who.ip);
    const visitorHash = who.userId
      ? this.hasher.hash('user', who.userId)
      : (deviceHash ?? ipHash);
    if (!visitorHash) return;
    // Auteur reconnu par le signal le plus fiable dont on dispose : compte ou appareil
    // (ouverture dans l'app), sinon adresse IP (navigateur). Deux personnes d'un même
    // foyer ou réseau qui ouvrent dans l'app restent ainsi distinctes.
    const selfOpen =
      who.userId || deviceHash
        ? (!!who.userId && share.userId === who.userId) ||
          (!!deviceHash && share.deviceHash === deviceHash)
        : !!ipHash && share.ipHash === ipHash;
    await this.prisma.shareOpen.createMany({
      data: [
        {
          shareId: share.id,
          userId: who.userId ?? null,
          visitorHash,
          day: utcDay(),
          selfOpen,
        },
      ],
      skipDuplicates: true,
    });
  }

  /** Ouverture depuis l'app (lien universel intercepté) : renvoie l'enseignement. */
  async resolve(code: string, who: Visitor) {
    const share = await this.findVisible(code);
    if (!share) throw new NotFoundException('Lien de partage introuvable.');
    await this.recordOpen(share, who);
    if (share.seriesId) {
      return {
        code,
        teachingId: null,
        seriesId: share.seriesId,
        deepLink: this.deepLinkSeries(share.seriesId),
        series: await this.catalog.findSeries(
          share.seriesId,
          who.userId ?? undefined,
        ),
      };
    }
    const teachingId = share.teachingId!;
    return {
      code,
      teachingId,
      seriesId: null,
      deepLink: this.deepLink(teachingId),
      teaching: await this.catalog.findTeaching(
        teachingId,
        who.userId ?? undefined,
      ),
    };
  }

  /** Ouverture dans un navigateur : données de la page web, ou null si le lien est mort. */
  async openInBrowser(code: string, who: Visitor) {
    const share = await this.findVisible(code);
    if (!share) return null;
    await this.recordOpen(share, who);
    if (share.seriesId) {
      const series = await this.catalog.findSeries(share.seriesId);
      return {
        kind:
          series.type === 'PODCAST'
            ? ('podcast' as const)
            : ('series' as const),
        title: series.title,
        preacherName: '',
        churchName: series.branch.organization.name,
        episodeCount: series.teachings.length,
        imageUrl: series.coverWideUrl ?? series.coverUrl,
        pageUrl: this.shareUrl(code),
        deepLink: this.deepLinkSeries(share.seriesId),
      };
    }
    const [teaching] = [
      ...(await this.catalog.presentVisibleByIds([share.teachingId!])).values(),
    ];
    if (!teaching) return null;
    // Serviteur de Dieu : « Prophète Jean K. » seul (pas d'église à citer, le titre n'est pas répété)
    const servant = teaching.servant;
    const servantName = servant
      ? servant.displayName
          .toLowerCase()
          .startsWith(servant.type.name.toLowerCase())
        ? servant.displayName
        : `${servant.type.name} ${servant.displayName}`
      : null;
    return {
      kind: 'teaching' as const,
      title: teaching.title,
      preacherName:
        servantName ??
        (teaching.preacher.title
          ? `${teaching.preacher.title} ${teaching.preacher.name}`
          : teaching.preacher.name),
      churchName: servant ? '' : teaching.branch.organization.name,
      imageUrl: teaching.coverWideUrl ?? teaching.coverUrl,
      pageUrl: this.shareUrl(code),
      deepLink: this.deepLink(share.teachingId!),
    };
  }
}

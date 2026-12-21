import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage, translated } from '../common/i18n/language';
import { seededShuffle } from '../common/utils/seeded-order';
import {
  MediaStatus,
  Prisma,
  TestimonyStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogService,
  visibleSeries,
  visibleTeaching,
} from '../teachings/catalog.service';
import {
  CursorQueryDto,
  FeaturedQueryDto,
  ReportTestimonyDto,
} from './dto/testimonies.dto';
import { TestimonyAccess } from './testimony-access';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from './testimony-media.service';
import {
  capPerKey,
  FEATURED_MAX_PER_ORGANIZATION,
  FEATURED_POOL_SIZE,
  FEATURED_WINDOW_DAYS,
  TESTIMONY_AUTO_HIDDEN_REASON,
  TESTIMONY_AUTO_HIDE_REPORTS,
  impactReasons,
  testimonyCharter,
  testimonyDisplayName,
} from './testimony-rules';

/** Témoignage publié, lisible par tous : validé par l'église, non masqué, prédication visible. */
export const publishedTestimony = (): Prisma.TestimonyWhereInput => ({
  status: TestimonyStatus.APPROVED,
  isHidden: false,
  // Voix et vidéo : seulement une fois la compression terminée
  OR: [{ mediaId: null }, { media: { status: MediaStatus.READY } }],
  teaching: visibleTeaching(),
});

const publicSelect = {
  id: true,
  text: true,
  anonymous: true,
  format: true,
  createdAt: true,
  teachingId: true,
  series: { select: { id: true, title: true } },
  media: { select: testimonyMediaSelect },
  impact: { select: { reasons: true } },
  user: { select: { firstName: true } },
} satisfies Prisma.TestimonySelect;

type PublicRow = Prisma.TestimonyGetPayload<{ select: typeof publicSelect }>;

/** Témoignages publiés (app et site), signalements et « Pour ce que vous vivez ». */
@Injectable()
export class TestimoniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
    private readonly access: TestimonyAccess,
    private readonly audit: AuditService,
    private readonly media: TestimonyMediaService,
  ) {}

  /** TestimonyPublic, avec la prédication présentée comme dans le catalogue. */
  private async present(rows: PublicRow[], viewerId?: string) {
    const teachings = await this.catalog.presentVisibleByIds(
      [...new Set(rows.map((r) => r.teachingId))],
      viewerId,
    );
    const items = await Promise.all(
      rows.map(async (r) => {
        const teaching = teachings.get(r.teachingId);
        if (!teaching) return null;
        return {
          id: r.id,
          text: r.text,
          reasons: r.impact.reasons,
          author: {
            displayName: testimonyDisplayName(r.user.firstName, r.anonymous),
          },
          anonymous: r.anonymous,
          format: r.format,
          /** Note vocale ou vidéo (url temporaire) ; null pour un témoignage écrit */
          media: await this.media.presentMedia(r.media),
          /** Série ou podcast auquel le témoignage est rattaché (teaching = l'épisode) */
          series: r.series,
          createdAt: r.createdAt,
          teaching,
        };
      }),
    );
    return items.filter((i) => i !== null);
  }

  /**
   * « Voir tout » de « Ce message a touché des vies » : tous les témoignages publiés, toutes églises
   * et chaînes confondues, du plus récent au plus ancien (ceux d'un message devenu invisible sont écartés).
   */
  async listAll(query: CursorQueryDto, viewer?: AuthUser) {
    const rows = await this.prisma.testimony.findMany({
      where: publishedTestimony(),
      select: publicSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.present(page, viewer?.id),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Témoignages publiés d'une prédication, du plus récent au plus ancien. */
  async listForTeaching(
    teachingId: string,
    query: CursorQueryDto,
    viewer?: AuthUser,
  ) {
    await this.access.teaching(teachingId);
    const rows = await this.prisma.testimony.findMany({
      where: { AND: [publishedTestimony(), { teachingId }] },
      select: publicSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.present(page, viewer?.id),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Témoignages publiés rattachés à une série ou un podcast, du plus récent au plus ancien. */
  async listForSeries(
    seriesId: string,
    query: CursorQueryDto,
    viewer?: AuthUser,
  ) {
    const series = await this.prisma.series.findFirst({
      where: { AND: [visibleSeries(), { id: seriesId }] },
      select: { id: true },
    });
    if (!series) throw new NotFoundException('Série introuvable.');
    const rows = await this.prisma.testimony.findMany({
      where: { AND: [publishedTestimony(), { seriesId }] },
      select: publicSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.present(page, viewer?.id),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Vitrine : témoignages publiés récents (6 mois), au plus 2 par église, dans un ordre qui
   * change chaque jour (même ordre pour tous pendant la journée).
   */
  async featured(query: FeaturedQueryDto, viewer?: AuthUser, now = new Date()) {
    const since = new Date(now.getTime() - FEATURED_WINDOW_DAYS * 86_400_000);
    const rows = await this.prisma.testimony.findMany({
      where: { AND: [publishedTestimony(), { moderatedAt: { gte: since } }] },
      select: {
        ...publicSelect,
        teaching: { select: { branch: { select: { organizationId: true } } } },
      },
      orderBy: [{ moderatedAt: 'desc' }, { id: 'asc' }],
      take: FEATURED_POOL_SIZE,
    });
    const capped = capPerKey(
      rows,
      (r) => r.teaching.branch.organizationId,
      FEATURED_MAX_PER_ORGANIZATION,
    );
    const day = now.toISOString().slice(0, 10);
    const picked = seededShuffle(capped, `testimonies-${day}`).slice(
      0,
      query.limit,
    );
    return { items: await this.present(picked, viewer?.id) };
  }

  /**
   * Signaler un témoignage publié (un signalement par fidèle, idempotent). À 3 signalements
   * distincts en attente, il est masqué automatiquement jusqu'à vérification par l'église.
   */
  async report(user: AuthUser, id: string, dto: ReportTestimonyDto) {
    const testimony = await this.prisma.testimony.findFirst({
      where: { AND: [publishedTestimony(), { id }] },
      select: { id: true, userId: true, teachingId: true },
    });
    if (!testimony) throw new NotFoundException('Témoignage introuvable.');
    if (testimony.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas signaler votre propre témoignage.',
      );
    }
    const autoHidden = await this.prisma.$transaction(async (tx) => {
      await tx.testimonyReport.createMany({
        data: [{ userId: user.id, testimonyId: id, reason: dto.reason }],
        skipDuplicates: true,
      });
      const pending = await tx.testimonyReport.count({
        where: { testimonyId: id, resolvedAt: null },
      });
      if (pending < TESTIMONY_AUTO_HIDE_REPORTS) return false;
      const { count } = await tx.testimony.updateMany({
        where: { id, isHidden: false },
        data: {
          isHidden: true,
          hiddenReason: TESTIMONY_AUTO_HIDDEN_REASON,
          hiddenAt: new Date(),
        },
      });
      return count > 0;
    });
    if (autoHidden) {
      await this.audit.log({
        action: 'testimony.auto_hide',
        entityType: 'testimony',
        entityId: id,
        data: { teachingId: testimony.teachingId },
      });
    }
    return { reported: true as const };
  }

  /** Charte et raisons de « Ce message m'a aidé », dans la langue de la requête. */
  charter(lang: AppLanguage = 'fr') {
    return { text: testimonyCharter(lang), reasons: impactReasons(lang) };
  }

  /**
   * « Pour ce que vous vivez » : situations de vie, chacune ouvrant la page d'un thème actif,
   * avec le nombre d'enseignements visibles de ce thème (`teachingCount`).
   * [nonEmpty] : seulement les besoins dont le thème a au moins un enseignement visible.
   */
  async needs(nonEmpty = false, lang: AppLanguage = 'fr') {
    const rows = await this.prisma.lifeNeed.findMany({
      where: {
        isActive: true,
        theme: {
          isActive: true,
          ...(nonEmpty
            ? { teachings: { some: { teaching: visibleTeaching() } } }
            : {}),
        },
      },
      select: {
        slug: true,
        label: true,
        labelEn: true,
        shortLabel: true,
        shortLabelEn: true,
        iconKey: true,
        theme: {
          select: {
            slug: true,
            name: true,
            nameEn: true,
            _count: {
              select: { teachings: { where: { teaching: visibleTeaching() } } },
            },
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { shortLabel: 'asc' }],
    });
    return {
      items: rows.map((r) => ({
        slug: r.slug,
        label: translated(lang, r.label, r.labelEn),
        shortLabel: translated(lang, r.shortLabel, r.shortLabelEn),
        icon: r.iconKey,
        themeSlug: r.theme.slug,
        themeName: translated(lang, r.theme.name, r.theme.nameEn),
        teachingCount: r.theme._count.teachings,
      })),
    };
  }
}

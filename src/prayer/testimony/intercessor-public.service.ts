import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../../common/dto/pagination-query.dto';
import { searchWords } from '../../common/dto/sort-query';
import { AppLanguage } from '../../common/i18n/language';
import {
  MediaStatus,
  Prisma,
  TestimonyFormat,
  TestimonyStatus,
  VerificationStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from '../../testimonies/testimony-media.service';
import { profilePhotoSelect, profilePhotoUrl } from '../../users/user-avatar';
import { IntercessorProfileService } from '../intercession/intercessor-profile.service';
import { prayerDisplayName } from '../prayer-rules';
import {
  AllPublicTestimoniesQueryDto,
  IntercessorDirectoryQueryDto,
  PublicTestimoniesQueryDto,
} from './prayer-testimony.dto';

const profileSelect = {
  id: true,
  displayName: true,
  ...profilePhotoSelect,
  bio: true,
  verifiedAt: true,
  createdAt: true,
  organization: { select: { id: true, name: true, slug: true } },
  country: { select: { iso2: true, name: true, timezone: true } },
} satisfies Prisma.IntercessorProfileSelect;

type PublicProfile = Prisma.IntercessorProfileGetPayload<{
  select: typeof profileSelect;
}>;

type Counts = { carried: number; answered: number };

/** Bloc « Prière » de l'accueil : visages montrés et témoignages proposés. */
const HIGHLIGHT_FACES = 4;
/** Accueil : 10 cartes au plus ; le 11e, s'il existe, fait apparaître « Voir tout » dans l'app. */
const HIGHLIGHT_TESTIMONIES = 11;

/** Témoignages visibles publiquement : consentis, approuvés, non masqués. */
const publicTestimony: Prisma.PrayerTestimonyWhereInput = {
  publicConsent: true,
  status: TestimonyStatus.APPROVED,
  isHidden: false,
  // Voix ou vidéo : seulement une fois prête (sinon une carte vide)
  OR: [
    { format: TestimonyFormat.TEXT },
    { media: { status: MediaStatus.READY } },
  ],
};

/** Témoignage tel que montré à l'accueil et dans « Voir tout ». */
const highlightSelect = {
  id: true,
  text: true,
  anonymous: true,
  city: true,
  format: true,
  media: { select: testimonyMediaSelect },
  createdAt: true,
  user: { select: { firstName: true } },
  _count: { select: { intercessors: true } },
} satisfies Prisma.PrayerTestimonySelect;

type HighlightRow = Prisma.PrayerTestimonyGetPayload<{
  select: typeof highlightSelect;
}>;

/** Page publique et annuaire des intercesseurs validés (aucune donnée de demande). */
@Injectable()
export class IntercessorPublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly profiles: IntercessorProfileService,
    private readonly media: TestimonyMediaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Sujets portés (engagements non retirés volontairement) et exaucés (la demande est exaucée, ou
   * l'engagement s'est terminé par un exaucement : la demande purgée ne fait pas disparaître le chiffre).
   */
  private async counts(ids: string[]): Promise<Map<string, Counts>> {
    const map = new Map<string, Counts>();
    if (ids.length === 0) return map;
    const rows = await this.prisma.$queryRaw<
      { intercessor_id: string; carried: number; answered: number }[]
    >`
      SELECT c.intercessor_id,
             COUNT(*)::int AS carried,
             (COUNT(*) FILTER (WHERE c.end_reason = 'ANSWERED' OR r.status = 'ANSWERED'))::int AS answered
      FROM intercessor_commitments c
      LEFT JOIN prayer_requests r ON r.id = c.request_id
      WHERE c.intercessor_id = ANY(${ids}::uuid[])
        AND (c.end_reason IS NULL OR c.end_reason <> 'WITHDRAWN')
      GROUP BY c.intercessor_id`;
    for (const r of rows)
      map.set(r.intercessor_id, { carried: r.carried, answered: r.answered });
    return map;
  }

  private async stats(p: PublicProfile, counts?: Counts) {
    const c = counts ?? (await this.counts([p.id])).get(p.id);
    const attendance = await this.profiles.attendanceOf(
      p.id,
      p.country.timezone,
    );
    return {
      requestsCarried: c?.carried ?? 0,
      answered: c?.answered ?? 0,
      attendanceRate: attendance.rate,
    };
  }

  private async head(p: PublicProfile) {
    return {
      id: p.id,
      displayName: p.displayName,
      photoUrl: await profilePhotoUrl(this.storage, p),
      organization: p.organization,
      country: { iso2: p.country.iso2, name: p.country.name },
      since: p.verifiedAt ?? p.createdAt,
    };
  }

  private async verified(id: string) {
    const p = await this.prisma.intercessorProfile.findFirst({
      where: { id, status: VerificationStatus.VERIFIED },
      select: profileSelect,
    });
    if (!p) throw new NotFoundException('Intercesseur introuvable.');
    return p;
  }

  async testimonies(
    id: string,
    query: PublicTestimoniesQueryDto,
    lang: AppLanguage,
  ) {
    const rows = await this.prisma.prayerTestimony.findMany({
      where: {
        ...publicTestimony,
        intercessors: { some: { intercessorId: id } },
      },
      select: {
        id: true,
        text: true,
        anonymous: true,
        city: true,
        format: true,
        media: { select: testimonyMediaSelect },
        createdAt: true,
        user: { select: { firstName: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await Promise.all(
        page.map(async (t) => ({
          id: t.id,
          text: t.text,
          format: t.format,
          media: await this.media.presentMedia(t.media),
          displayName: prayerDisplayName(t.user.firstName, t.anonymous, lang),
          city: t.city,
          createdAt: t.createdAt,
        })),
      ),
      nextCursor:
        rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Pagination des témoignages d'un profil validé (404 sinon). */
  async testimoniesOf(
    id: string,
    query: PublicTestimoniesQueryDto,
    lang: AppLanguage,
  ) {
    await this.verified(id);
    return this.testimonies(id, query, lang);
  }

  async page(id: string, lang: AppLanguage) {
    const p = await this.verified(id);
    const [stats, testimonies] = await Promise.all([
      this.stats(p),
      this.testimonies(id, new PublicTestimoniesQueryDto(), lang),
    ]);
    return { ...(await this.head(p)), bio: p.bio, stats, testimonies };
  }

  /**
   * Bloc « Prière » de l'accueil de l'app : nombre d'intercesseurs validés, quelques visages
   * (avec photo d'abord) et les derniers témoignages d'exaucement publics, tous intercesseurs confondus.
   */
  async highlights(lang: AppLanguage) {
    const verified = { status: VerificationStatus.VERIFIED };
    const [total, faces, rows] = await Promise.all([
      this.prisma.intercessorProfile.count({ where: verified }),
      this.prisma.intercessorProfile.findMany({
        where: verified,
        select: { id: true, displayName: true, ...profilePhotoSelect },
        // Avec selfie d'abord
        orderBy: [
          { user: { avatarMediaId: { sort: 'asc', nulls: 'last' } } },
          { verifiedAt: { sort: 'desc', nulls: 'last' } },
          { id: 'asc' },
        ],
        take: HIGHLIGHT_FACES,
      }),
      this.prisma.prayerTestimony.findMany({
        where: publicTestimony,
        select: highlightSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: HIGHLIGHT_TESTIMONIES,
      }),
    ]);
    return {
      intercessors: {
        total,
        items: await Promise.all(
          faces.map(async ({ user, ...f }) => ({
            ...f,
            photoUrl: await profilePhotoUrl(this.storage, { user }),
          })),
        ),
      },
      testimonies: await Promise.all(
        rows.map((t) => this.presentHighlight(t, lang)),
      ),
    };
  }

  /**
   * « Voir tout » des prières exaucées de l'accueil : tous les témoignages publiés, tous
   * intercesseurs confondus, du plus récent au plus ancien, au même format que l'accueil.
   */
  async allTestimonies(query: AllPublicTestimoniesQueryDto, lang: AppLanguage) {
    const [total, rows] = await Promise.all([
      this.prisma.prayerTestimony.count({ where: publicTestimony }),
      this.prisma.prayerTestimony.findMany({
        where: publicTestimony,
        select: highlightSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paginate(query),
      }),
    ]);
    return {
      items: await Promise.all(rows.map((t) => this.presentHighlight(t, lang))),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  private async presentHighlight(t: HighlightRow, lang: AppLanguage) {
    return {
      id: t.id,
      text: t.text,
      format: t.format,
      media: await this.media.presentMedia(t.media),
      displayName: prayerDisplayName(t.user.firstName, t.anonymous, lang),
      city: t.city,
      createdAt: t.createdAt,
      intercessorsCount: t._count.intercessors,
    };
  }

  /** Annuaire : profils validés, tri par sujets exaucés (défaut) ou plus récents. */
  async directory(query: IntercessorDirectoryQueryDto) {
    const words = searchWords(query.q);
    const where: Prisma.IntercessorProfileWhereInput = {
      status: VerificationStatus.VERIFIED,
      country: query.country
        ? { iso2: query.country.toUpperCase() }
        : undefined,
      AND: words.map((w) => ({
        displayName: { contains: w, mode: 'insensitive' as const },
      })),
    };
    const sort = query.sort ?? 'answered';
    const all = await this.prisma.intercessorProfile.findMany({
      where,
      select: { id: true, verifiedAt: true, createdAt: true },
    });
    const counts = await this.counts(all.map((p) => p.id));
    const since = (p: { verifiedAt: Date | null; createdAt: Date }) =>
      (p.verifiedAt ?? p.createdAt).getTime();
    const ordered = [...all].sort((a, b) => {
      if (sort === 'answered') {
        const d =
          (counts.get(b.id)?.answered ?? 0) - (counts.get(a.id)?.answered ?? 0);
        if (d !== 0) return d;
      }
      return since(b) - since(a) || a.id.localeCompare(b.id);
    });
    const pageIds = ordered
      .slice((query.page - 1) * query.limit, query.page * query.limit)
      .map((p) => p.id);
    const rows = await this.prisma.intercessorProfile.findMany({
      where: { id: { in: pageIds } },
      select: profileSelect,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = await Promise.all(
      pageIds.flatMap((id) => {
        const p = byId.get(id);
        return p
          ? [
              Promise.all([this.stats(p, counts.get(id)), this.head(p)]).then(
                ([stats, head]) => ({
                  ...head,
                  bio: p.bio,
                  stats,
                }),
              ),
            ]
          : [];
      }),
    );
    return { items, total: all.length, page: query.page, limit: query.limit };
  }
}

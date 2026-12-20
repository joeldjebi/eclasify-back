import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { countedComments } from '../comments/comment-rules';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { localizeName } from '../common/i18n/reference-data';
import { currentLanguage } from '../common/i18n/request-language';
import {
  MediaKind,
  MediaStatus,
  Prisma,
  SeriesType,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { CoverImageService } from '../media/cover-image.service';
import { MEDIA_RULES } from '../media/media-rules';
import { MediaService } from '../media/media.service';
import { probeDurationSec } from '../media/probe';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  teachingThemesSelect,
  firstVideoEpisode,
} from '../teachings/catalog.service';
import {
  coverImageSelect,
  resolveCover,
  videoThumbnailSelect,
} from '../teachings/cover';
import { MAX_THEMES_PER_TEACHING } from '../themes/default-themes';
import {
  CreateServantSeriesDto,
  CreateServantTeachingDto,
  PublishServantSeriesDto,
  ReorderServantEpisodesDto,
  ServantSeriesQueryDto,
  ServantTeachingsQueryDto,
  UpdateServantSeriesDto,
  UpdateServantTeachingDto,
} from './dto/servant-content.dto';
import { ServantChannelService } from './servant-channel.service';
import {
  durationExceededMessage,
  servantDurationLimits,
} from './servant-rules';

const NO_PROFILE = 'Vous n’avez pas encore de profil de serviteur.';
const FILE_UNREADABLE = 'Le contenu du fichier ne correspond pas à son type.';

/** Pourquoi un serviteur ne peut pas publier (null : il peut). */
export type CannotPublishReason = 'PENDING' | 'REJECTED' | 'SUSPENDED';

const REASON_MESSAGES: Record<CannotPublishReason, { fr: string; en: string }> =
  {
    PENDING: {
      fr: 'Votre profil de serviteur est en cours de vérification : vous pourrez publier dès sa validation.',
      en: 'Your servant profile is being reviewed: you will be able to publish once it is approved.',
    },
    REJECTED: {
      fr: 'Votre demande de serviteur n’a pas été retenue : vous ne pouvez pas publier.',
      en: 'Your servant request was not approved: you cannot publish.',
    },
    SUSPENDED: {
      fr: 'Votre profil de serviteur est suspendu : vous ne pouvez pas publier.',
      en: 'Your servant profile is suspended: you cannot publish.',
    },
  };

const REASON_BY_STATUS: Partial<
  Record<VerificationStatus, CannotPublishReason>
> = {
  PENDING: 'PENDING',
  REJECTED: 'REJECTED',
  SUSPENDED: 'SUSPENDED',
};

const teachingSelect = {
  id: true,
  title: true,
  description: true,
  language: true,
  status: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  episodeNumber: true,
  commentsEnabled: true,
  hiddenByAdmin: true,
  adminHiddenReason: true,
  adminHiddenAt: true,
  series: {
    select: {
      id: true,
      title: true,
      type: true,
      cover: { select: coverImageSelect },
    },
  },
  media: {
    select: {
      id: true,
      status: true,
      durationSec: true,
      error: true,
      ...videoThumbnailSelect,
    },
  },
  cover: { select: { id: true, ...coverImageSelect } },
  themes: teachingThemesSelect,
  _count: { select: { likes: true, comments: { where: countedComments } } },
} satisfies Prisma.TeachingSelect;

type TeachingRow = Prisma.TeachingGetPayload<{
  select: typeof teachingSelect;
}>;

const seriesSelect = {
  id: true,
  title: true,
  description: true,
  type: true,
  language: true,
  coverId: true,
  createdAt: true,
  cover: { select: coverImageSelect },
  teachings: firstVideoEpisode(),
} satisfies Prisma.SeriesSelect;

type SeriesRow = Prisma.SeriesGetPayload<{ select: typeof seriesSelect }>;

type Profile = Awaited<ReturnType<ServantContentService['profileOf']>>;

/**
 * Publication par le serviteur de Dieu (depuis l'app uniquement) : fichiers, enseignements, séries et
 * podcasts de sa chaîne. Le serviteur n'a aucun rôle de branche : chaque appel retrouve sa chaîne
 * par son profil (ServantProfile.channelOrganizationId) et n'agit que sur ce qui lui appartient.
 * Écrire exige un profil validé ; lire reste possible quand le profil est suspendu (« Mon espace »
 * en lecture seule).
 */
@Injectable()
export class ServantContentService {
  private readonly logger = new Logger(ServantContentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly channels: ServantChannelService,
    private readonly media: MediaService,
    private readonly covers: CoverImageService,
  ) {}

  /* ───────── Chaîne ───────── */

  /** `GET /me/servant/channel` : peut-il publier, limites d'envoi, statistiques. */
  async channel(userId: string) {
    const profile = await this.profileOf(userId);
    const reason = REASON_BY_STATUS[profile.status] ?? null;
    const lang = currentLanguage();
    const org = profile.channelOrganizationId;
    const [followers, listens, teachings, series, podcasts] = await Promise.all(
      [
        this.prisma.servantFollow.count({ where: { servantId: profile.id } }),
        org
          ? this.prisma.qualifiedListen.count({
              where: {
                teaching: { branch: { organizationId: org } },
                // Les écoutes du propriétaire ne comptent pas
                OR: [{ userId: null }, { userId: { not: userId } }],
              },
            })
          : 0,
        org
          ? this.prisma.teaching.count({
              where: {
                branch: { organizationId: org },
                status: TeachingStatus.PUBLISHED,
              },
            })
          : 0,
        this.countSeries(org, SeriesType.SERIES),
        this.countSeries(org, SeriesType.PODCAST),
      ],
    );
    return {
      canPublish: reason === null,
      reason,
      reasonMessage: reason ? REASON_MESSAGES[reason][lang] : null,
      limits: {
        ...servantDurationLimits(profile.country),
        maxBytes: {
          audio: MEDIA_RULES.AUDIO.maxBytes,
          video: MEDIA_RULES.VIDEO.maxBytes,
          image: MEDIA_RULES.IMAGE.maxBytes,
        },
      },
      stats: { followers, listens, teachings, series, podcasts },
    };
  }

  private countSeries(org: string | null, type: SeriesType) {
    return org
      ? this.prisma.series.count({
          where: { branch: { organizationId: org }, type, isDraft: false },
        })
      : Promise.resolve(0);
  }

  /* ───────── Fichiers ───────── */

  /**
   * `POST /me/servant/media` : contrôle (type, taille, signature), mesure la durée AVANT tout
   * stockage et refuse au-delà de la limite du pays, crée la chaîne au premier envoi, puis lance la
   * conversion. La durée est contrôlée une seconde fois après conversion (limite + 5 s).
   */
  async uploadMedia(
    userId: string,
    kind: MediaKind,
    file: Express.Multer.File | undefined,
  ) {
    try {
      if (!file) throw new BadRequestException('Fichier manquant.');
      const profile = await this.profileOf(userId);
      this.assertCanPublish(profile);
      await this.media.validateFile(kind, file);
      let maxDurationSec: number | undefined;
      let durationSec: number | undefined;
      if (kind === MediaKind.AUDIO || kind === MediaKind.VIDEO) {
        const limits = servantDurationLimits(profile.country);
        maxDurationSec =
          kind === MediaKind.VIDEO ? limits.videoMaxSec : limits.audioMaxSec;
        const duration = await probeDurationSec(file.path);
        if (!Number.isFinite(duration) || duration <= 0) {
          throw new BadRequestException(FILE_UNREADABLE);
        }
        if (duration > maxDurationSec) {
          throw new BadRequestException(
            durationExceededMessage(kind, maxDurationSec),
          );
        }
        durationSec = Math.max(1, Math.round(duration));
      }
      const { organizationId } = await this.channels.ensureChannel(profile.id);
      const row = await this.media.store(organizationId, userId, kind, file, {
        maxDurationSec,
        durationSec,
      });
      await this.audit.log({
        actorId: userId,
        action: 'servant.media_upload',
        entityType: 'media_file',
        entityId: row.id,
        data: { kind },
      });
      return this.presentMedia(row, null);
    } finally {
      if (file) await rm(file.path, { force: true });
    }
  }

  /** `GET /me/servant/media/:id` : état du traitement d'un de mes fichiers. */
  async getMedia(userId: string, mediaId: string) {
    const profile = await this.profileOf(userId);
    const row = profile.channelOrganizationId
      ? await this.prisma.mediaFile.findFirst({
          where: { id: mediaId, organizationId: profile.channelOrganizationId },
          select: {
            id: true,
            kind: true,
            status: true,
            durationSec: true,
            sizeBytes: true,
            error: true,
            createdAt: true,
            originalPath: true,
          },
        })
      : null;
    if (!row) throw new NotFoundException('Fichier introuvable.');
    return this.presentMedia(
      row,
      row.kind === MediaKind.IMAGE
        ? await this.storage.signedUrl(row.originalPath)
        : null,
    );
  }

  private presentMedia(
    m: {
      id: string;
      kind: MediaKind;
      status: MediaStatus;
      durationSec: number | null;
      sizeBytes: bigint;
      error: string | null;
      createdAt: Date;
    },
    previewUrl: string | null,
  ) {
    return {
      id: m.id,
      kind: m.kind,
      status: m.status,
      durationSec: m.durationSec,
      sizeBytes: Number(m.sizeBytes),
      error: m.error,
      previewUrl,
      createdAt: m.createdAt,
    };
  }

  /* ───────── Enseignements ───────── */

  async listTeachings(userId: string, query: ServantTeachingsQueryDto) {
    const profile = await this.profileOf(userId);
    const org = profile.channelOrganizationId;
    if (!org) {
      return { items: [], total: 0, page: query.page, limit: query.limit };
    }
    const where: Prisma.TeachingWhereInput = {
      branch: { organizationId: org },
      status: query.status,
      seriesId: query.seriesId,
      media: query.type ? { kind: query.type } : undefined,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.teaching.findMany({
        where,
        select: teachingSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.teaching.count({ where }),
    ]);
    return {
      items: await this.presentTeachings(rows, profile),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getTeaching(userId: string, teachingId: string) {
    const profile = await this.profileOf(userId);
    const row = await this.ownTeaching(profile, teachingId);
    return (await this.presentTeachings([row], profile))[0];
  }

  async createTeaching(userId: string, dto: CreateServantTeachingDto) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    if (dto.seriesId && dto.newSeries) {
      throw new BadRequestException(
        'Choisissez une série existante ou créez-en une nouvelle, pas les deux.',
      );
    }
    const { organizationId, branchId } = await this.channels.ensureChannel(
      profile.id,
    );
    await this.checkMedia(organizationId, dto.mediaId);
    await this.checkCover(organizationId, dto.coverId);
    if (dto.newSeries) {
      await this.checkCover(organizationId, dto.newSeries.coverId);
    }
    const themeIds = await this.checkThemes(dto.themeIds);
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      let seriesId: string | null = null;
      let seriesLanguage: string | undefined;
      let episodeNumber: number | null = null;
      if (dto.newSeries) {
        const series = await tx.series.create({
          data: {
            branchId,
            type: dto.newSeries.type,
            title: dto.newSeries.title,
            description: dto.newSeries.description,
            language: dto.language ?? 'fr',
            coverId: dto.newSeries.coverId,
          },
          select: { id: true, language: true },
        });
        seriesId = series.id;
        seriesLanguage = series.language;
        episodeNumber = 1;
      } else if (dto.seriesId) {
        const series = await this.lockOwnSeries(
          tx,
          organizationId,
          dto.seriesId,
        );
        seriesId = series.id;
        seriesLanguage = series.language;
        episodeNumber = await this.nextEpisodeNumber(tx, series.id);
      }
      return tx.teaching.create({
        data: {
          branchId,
          preacherId: userId,
          createdById: userId,
          title: dto.title,
          description: dto.description,
          language: dto.language ?? seriesLanguage,
          seriesId,
          episodeNumber,
          mediaId: dto.mediaId,
          coverId: dto.coverId,
          commentsEnabled: dto.commentsEnabled,
          status: dto.publish ? TeachingStatus.PUBLISHED : TeachingStatus.DRAFT,
          publishedAt: dto.publish ? now : null,
          themes: themeIds?.length
            ? { create: themeIds.map((themeId) => ({ themeId })) }
            : undefined,
        },
        select: teachingSelect,
      });
    });
    await this.audit.log({
      actorId: userId,
      action: dto.publish
        ? 'servant.teaching_publish'
        : 'servant.teaching_create',
      entityType: 'teaching',
      entityId: created.id,
      data: { title: dto.title, seriesId: created.series?.id ?? null },
    });
    return (await this.presentTeachings([created], profile))[0];
  }

  async updateTeaching(
    userId: string,
    teachingId: string,
    dto: UpdateServantTeachingDto,
  ) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const current = await this.ownTeaching(profile, teachingId);
    if (current.status === TeachingStatus.ARCHIVED) {
      throw new BadRequestException(
        'Un enseignement archivé ne peut pas être modifié.',
      );
    }
    const organizationId = profile.channelOrganizationId!;
    await this.checkCover(organizationId, dto.coverId);
    const themeIds = await this.checkThemes(dto.themeIds, teachingId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const data: Prisma.TeachingUncheckedUpdateInput = {
        title: dto.title,
        description: dto.description,
        language: dto.language,
        coverId: dto.coverId,
        commentsEnabled: dto.commentsEnabled,
      };
      if (dto.seriesId === null) {
        data.seriesId = null;
        data.episodeNumber = null;
      } else if (dto.seriesId && dto.seriesId !== current.series?.id) {
        const series = await this.lockOwnSeries(
          tx,
          organizationId,
          dto.seriesId,
        );
        data.seriesId = series.id;
        data.episodeNumber = await this.nextEpisodeNumber(tx, series.id);
      }
      if (themeIds) {
        await tx.teachingTheme.deleteMany({ where: { teachingId } });
        await tx.teachingTheme.createMany({
          data: themeIds.map((themeId) => ({ teachingId, themeId })),
        });
      }
      return tx.teaching.update({
        where: { id: teachingId },
        data,
        select: teachingSelect,
      });
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.teaching_update',
      entityType: 'teaching',
      entityId: teachingId,
      data: { fields: Object.keys(dto) },
    });
    return (await this.presentTeachings([updated], profile))[0];
  }

  /**
   * Publier un brouillon (ou republier un enseignement retiré). Un fichier encore en traitement est
   * accepté : l'enseignement est « publié » tout de suite et devient visible dès que le fichier est prêt.
   */
  async publishTeaching(userId: string, teachingId: string) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const current = await this.ownTeaching(profile, teachingId);
    if (
      current.status !== TeachingStatus.DRAFT &&
      current.status !== TeachingStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'Seul un brouillon ou un enseignement archivé peut être publié.',
      );
    }
    if (!current.media) {
      throw new BadRequestException(
        'Ajoutez un fichier audio avant de publier.',
      );
    }
    if (current.media.status === MediaStatus.FAILED) {
      throw new BadRequestException(
        "Le fichier audio n'a pas pu être traité : envoyez-en un autre.",
      );
    }
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: { status: TeachingStatus.PUBLISHED, publishedAt: new Date() },
      select: teachingSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.teaching_publish',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return (await this.presentTeachings([updated], profile))[0];
  }

  /** Retirer un enseignement publié de la publication (il reste dans Mon espace, republiable). */
  async archiveTeaching(userId: string, teachingId: string) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const current = await this.ownTeaching(profile, teachingId);
    if (current.status !== TeachingStatus.PUBLISHED) {
      throw new BadRequestException(
        'Seul un enseignement publié peut être retiré de la publication.',
      );
    }
    const updated = await this.prisma.teaching.update({
      where: { id: teachingId },
      data: { status: TeachingStatus.ARCHIVED },
      select: teachingSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.teaching_archive',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return (await this.presentTeachings([updated], profile))[0];
  }

  /** Supprimer un brouillon (ses fichiers inutilisés partent avec lui). */
  async removeTeaching(userId: string, teachingId: string) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const current = await this.ownTeaching(profile, teachingId);
    if (current.status !== TeachingStatus.DRAFT) {
      throw new BadRequestException(
        'Seul un brouillon peut être supprimé. Retirez plutôt les enseignements publiés de la publication.',
      );
    }
    await this.prisma.teaching.delete({ where: { id: teachingId } });
    await this.purgeUnusedMedia(
      [current.media?.id, current.cover?.id].filter((id): id is string => !!id),
    );
    await this.audit.log({
      actorId: userId,
      action: 'servant.teaching_delete',
      entityType: 'teaching',
      entityId: teachingId,
      data: { title: current.title },
    });
  }

  /* ───────── Séries et podcasts ───────── */

  async listSeries(userId: string, query: ServantSeriesQueryDto) {
    const profile = await this.profileOf(userId);
    const org = profile.channelOrganizationId;
    if (!org) return [];
    const rows = await this.prisma.series.findMany({
      where: {
        branch: { organizationId: org },
        type: query.type,
        isDraft: false,
      },
      select: seriesSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return this.presentSeries(rows);
  }

  async createSeries(userId: string, dto: CreateServantSeriesDto) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const { organizationId, branchId } = await this.channels.ensureChannel(
      profile.id,
    );
    await this.checkCover(organizationId, dto.coverId);
    const row = await this.prisma.series.create({
      data: {
        branchId,
        type: dto.type ?? SeriesType.SERIES,
        title: dto.title,
        description: dto.description,
        language: dto.language ?? 'fr',
        coverId: dto.coverId,
      },
      select: seriesSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.series_create',
      entityType: 'series',
      entityId: row.id,
      data: { title: dto.title, type: row.type },
    });
    return (await this.presentSeries([row]))[0];
  }

  async updateSeries(
    userId: string,
    seriesId: string,
    dto: UpdateServantSeriesDto,
  ) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    await this.ownSeries(profile, seriesId);
    await this.checkCover(profile.channelOrganizationId!, dto.coverId);
    const row = await this.prisma.series.update({
      where: { id: seriesId },
      data: {
        title: dto.title,
        description: dto.description,
        language: dto.language,
        coverId: dto.coverId,
      },
      select: seriesSelect,
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.series_update',
      entityType: 'series',
      entityId: seriesId,
      data: { fields: Object.keys(dto) },
    });
    return (await this.presentSeries([row]))[0];
  }

  /**
   * Nouvel ordre des épisodes (assistant « Série ou podcast ») : la liste doit contenir exactement
   * les enseignements de la série, archivés compris ; les numéros deviennent 1, 2, 3…
   */
  async reorderEpisodes(
    userId: string,
    seriesId: string,
    dto: ReorderServantEpisodesDto,
  ) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    await this.ownSeries(profile, seriesId);
    const rows = await this.prisma.teaching.findMany({
      where: { seriesId },
      select: { id: true },
    });
    const current = new Set(rows.map((t) => t.id));
    if (
      dto.teachingIds.length !== current.size ||
      dto.teachingIds.some((id) => !current.has(id))
    ) {
      throw new BadRequestException(
        'La liste doit contenir exactement les épisodes de la série.',
      );
    }
    await this.prisma.$transaction(
      dto.teachingIds.map((id, i) =>
        this.prisma.teaching.update({
          where: { id },
          data: { episodeNumber: i + 1 },
        }),
      ),
    );
    await this.audit.log({
      actorId: userId,
      action: 'servant.series_reorder',
      entityType: 'series',
      entityId: seriesId,
      data: { count: dto.teachingIds.length },
    });
    return { seriesId, teachingIds: dto.teachingIds };
  }

  /**
   * Publier d'un coup les brouillons d'une série (tous, ou ceux de [dto.teachingIds]). Un fichier
   * encore en traitement est accepté, comme pour un message seul ; un fichier en échec bloque tout,
   * pour que le serviteur le remplace ou le retire avant de publier.
   */
  async publishSeries(
    userId: string,
    seriesId: string,
    dto: PublishServantSeriesDto,
  ) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    await this.ownSeries(profile, seriesId);
    const drafts = await this.prisma.teaching.findMany({
      where: {
        seriesId,
        status: TeachingStatus.DRAFT,
        ...(dto.teachingIds ? { id: { in: dto.teachingIds } } : {}),
      },
      select: {
        id: true,
        title: true,
        mediaId: true,
        media: { select: { status: true } },
      },
    });
    if (dto.teachingIds && drafts.length !== dto.teachingIds.length) {
      throw new BadRequestException(
        'Certains épisodes ne sont pas des brouillons de cette série.',
      );
    }
    if (drafts.length === 0) {
      throw new BadRequestException(
        'Aucun brouillon à publier dans cette série.',
      );
    }
    const blocked = drafts.find(
      (t) => !t.mediaId || t.media?.status === MediaStatus.FAILED,
    );
    if (blocked) {
      throw new BadRequestException(
        `Le fichier de « ${blocked.title} » n'a pas pu être traité : remplacez-le ou retirez cet épisode.`,
      );
    }
    const ids = drafts.map((t) => t.id);
    await this.prisma.teaching.updateMany({
      where: { id: { in: ids }, status: TeachingStatus.DRAFT },
      data: { status: TeachingStatus.PUBLISHED, publishedAt: new Date() },
    });
    await this.audit.log({
      actorId: userId,
      action: 'servant.series_publish',
      entityType: 'series',
      entityId: seriesId,
      data: { count: ids.length },
    });
    return { seriesId, published: ids.length, teachingIds: ids };
  }

  async removeSeries(userId: string, seriesId: string) {
    const profile = await this.profileOf(userId);
    this.assertCanPublish(profile);
    const series = await this.ownSeries(profile, seriesId);
    const count = await this.prisma.teaching.count({ where: { seriesId } });
    if (count > 0) {
      throw new BadRequestException(
        'Cette série contient encore des enseignements : retirez-les ou archivez-les dans une autre série avant de la supprimer.',
      );
    }
    await this.prisma.series.delete({ where: { id: seriesId } });
    if (series.coverId) await this.purgeUnusedMedia([series.coverId]);
    await this.audit.log({
      actorId: userId,
      action: 'servant.series_delete',
      entityType: 'series',
      entityId: seriesId,
      data: { title: series.title },
    });
  }

  /* ───────── Présentation ───────── */

  private async presentTeachings(rows: TeachingRow[], profile: Profile) {
    const ids = rows.map((r) => r.id);
    const listens = ids.length
      ? await this.prisma.qualifiedListen.groupBy({
          by: ['teachingId'],
          where: {
            teachingId: { in: ids },
            OR: [{ userId: null }, { userId: { not: profile.userId } }],
          },
          _count: { _all: true },
        })
      : [];
    const listenCount = new Map(
      listens.map((l) => [l.teachingId, l._count._all]),
    );
    const lang = currentLanguage();
    return Promise.all(
      rows.map(async (t) => {
        const visibility = this.visibility(t, profile);
        return {
          id: t.id,
          title: t.title,
          description: t.description,
          language: t.language,
          status: t.status,
          /** VISIBLE | PROCESSING | FAILED | DRAFT | ARCHIVED | HIDDEN_BY_ADMIN | SUSPENDED */
          visibility,
          isPubliclyVisible: visibility === 'VISIBLE',
          publishedAt: t.publishedAt,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
          episodeNumber: t.episodeNumber,
          commentsEnabled: t.commentsEnabled,
          hiddenByAdmin: t.hiddenByAdmin,
          adminHiddenReason: t.hiddenByAdmin ? t.adminHiddenReason : null,
          series: t.series
            ? { id: t.series.id, title: t.series.title, type: t.series.type }
            : null,
          media: t.media
            ? {
                id: t.media.id,
                kind: t.media.kind,
                status: t.media.status,
                durationSec: t.media.durationSec,
                error: t.media.error,
              }
            : null,
          coverId: t.cover?.id ?? null,
          ...(await resolveCover(this.storage, {
            teaching: t.cover,
            series: t.series?.cover,
            video: t.media,
          })),
          themes: t.themes.map((x) => localizeName(x.theme, lang)),
          counts: {
            likes: t._count.likes,
            comments: t.commentsEnabled ? t._count.comments : 0,
            listens: listenCount.get(t.id) ?? 0,
          },
        };
      }),
    );
  }

  /** Où en est l'enseignement vis-à-vis des fidèles. */
  private visibility(t: TeachingRow, profile: Profile) {
    if (t.hiddenByAdmin) return 'HIDDEN_BY_ADMIN' as const;
    if (t.status === TeachingStatus.DRAFT) return 'DRAFT' as const;
    if (t.status === TeachingStatus.ARCHIVED) return 'ARCHIVED' as const;
    if (profile.status !== VerificationStatus.VERIFIED)
      return 'SUSPENDED' as const;
    if (t.media?.status === MediaStatus.FAILED) return 'FAILED' as const;
    if (t.media?.status !== MediaStatus.READY) return 'PROCESSING' as const;
    return 'VISIBLE' as const;
  }

  private async presentSeries(rows: SeriesRow[]) {
    const ids = rows.map((r) => r.id);
    const groups = ids.length
      ? await this.prisma.teaching.groupBy({
          by: ['seriesId', 'status'],
          where: { seriesId: { in: ids } },
          _count: { _all: true },
          _max: { episodeNumber: true },
        })
      : [];
    return Promise.all(
      rows.map(async (s) => {
        const mine = groups.filter((g) => g.seriesId === s.id);
        const total = mine.reduce((n, g) => n + g._count._all, 0);
        const highest = Math.max(
          0,
          ...mine.map((g) => g._max.episodeNumber ?? 0),
        );
        return {
          id: s.id,
          title: s.title,
          description: s.description,
          type: s.type,
          language: s.language,
          coverId: s.coverId,
          ...(await resolveCover(this.storage, {
            series: s.cover,
            video: s.teachings[0]?.media,
          })),
          teachingCount: mine
            .filter((g) => g.status !== TeachingStatus.ARCHIVED)
            .reduce((n, g) => n + g._count._all, 0),
          publishedCount:
            mine.find((g) => g.status === TeachingStatus.PUBLISHED)?._count
              ._all ?? 0,
          nextEpisodeNumber: (highest || total) + 1,
          createdAt: s.createdAt,
        };
      }),
    );
  }

  /* ───────── Règles et vérifications ───────── */

  private async profileOf(userId: string) {
    const profile = await this.prisma.servantProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        status: true,
        channelOrganizationId: true,
        country: {
          select: {
            servantAudioMaxMinutes: true,
            servantVideoMaxMinutes: true,
          },
        },
      },
    });
    if (!profile) throw new NotFoundException(NO_PROFILE);
    return profile;
  }

  /** Écrire (envoyer, publier, modifier) exige un profil validé. */
  private assertCanPublish(profile: Profile) {
    const reason = REASON_BY_STATUS[profile.status];
    if (reason) throw new ForbiddenException(REASON_MESSAGES[reason].fr);
  }

  private async ownTeaching(profile: Profile, teachingId: string) {
    const row = profile.channelOrganizationId
      ? await this.prisma.teaching.findFirst({
          where: {
            id: teachingId,
            branch: { organizationId: profile.channelOrganizationId },
          },
          select: teachingSelect,
        })
      : null;
    if (!row) throw new NotFoundException('Enseignement introuvable.');
    return row;
  }

  private async ownSeries(profile: Profile, seriesId: string) {
    const row = profile.channelOrganizationId
      ? await this.prisma.series.findFirst({
          where: {
            id: seriesId,
            branch: { organizationId: profile.channelOrganizationId },
          },
          select: { id: true, title: true, coverId: true },
        })
      : null;
    if (!row) throw new NotFoundException('Série introuvable.');
    return row;
  }

  /** Série de la chaîne, verrouillée le temps d'attribuer le numéro d'épisode. */
  private async lockOwnSeries(
    tx: Prisma.TransactionClient,
    organizationId: string,
    seriesId: string,
  ) {
    await tx.$queryRaw`SELECT id FROM series WHERE id = ${seriesId}::uuid FOR UPDATE`;
    const series = await tx.series.findFirst({
      where: { id: seriesId, branch: { organizationId } },
      select: { id: true, language: true },
    });
    if (!series) throw new NotFoundException('Série introuvable.');
    return series;
  }

  /** Numéro du prochain épisode : le plus grand numéro de la série + 1. */
  private async nextEpisodeNumber(
    tx: Prisma.TransactionClient,
    seriesId: string,
  ) {
    const agg = await tx.teaching.aggregate({
      where: { seriesId },
      _max: { episodeNumber: true },
      _count: { _all: true },
    });
    return (agg._max.episodeNumber ?? agg._count._all) + 1;
  }

  /** Audio ou vidéo de ma chaîne, pas en échec, pas déjà utilisé par un autre enseignement. */
  private async checkMedia(organizationId: string, mediaId: string) {
    const media = await this.prisma.mediaFile.findFirst({
      where: { id: mediaId, organizationId, forDubbing: false },
      select: {
        kind: true,
        status: true,
        teachingsMedia: { select: { id: true }, take: 1 },
      },
    });
    if (
      !media ||
      (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
    ) {
      throw new BadRequestException('Fichier audio ou vidéo invalide.');
    }
    if (media.status === MediaStatus.FAILED) {
      throw new BadRequestException(
        "Le fichier audio n'a pas pu être traité : envoyez-en un autre.",
      );
    }
    if (media.teachingsMedia.length > 0) {
      throw new BadRequestException(
        'Ce fichier est déjà utilisé par un autre enseignement.',
      );
    }
  }

  /** Pochette : image prête de ma chaîne ; ses versions recadrées sont créées. */
  private async checkCover(organizationId: string, coverId?: string | null) {
    if (!coverId) return;
    const cover = await this.prisma.mediaFile.findFirst({
      where: { id: coverId, organizationId },
      select: { kind: true, status: true },
    });
    if (
      !cover ||
      cover.kind !== MediaKind.IMAGE ||
      cover.status !== MediaStatus.READY
    ) {
      throw new BadRequestException('Image de couverture invalide.');
    }
    await this.covers.ensureVariants(coverId);
  }

  /** Thèmes : trois au maximum, existants et actifs (ceux déjà rattachés à l'enseignement restent permis). */
  private async checkThemes(themeIds?: string[], teachingId?: string) {
    if (themeIds === undefined) return undefined;
    if (themeIds.length > MAX_THEMES_PER_TEACHING) {
      throw new BadRequestException('Trois thèmes au maximum.');
    }
    if (themeIds.length === 0) return [];
    const found = await this.prisma.theme.findMany({
      where: {
        id: { in: themeIds },
        OR: [
          { isActive: true },
          ...(teachingId ? [{ teachings: { some: { teachingId } } }] : []),
        ],
      },
      select: { id: true },
    });
    if (found.length !== new Set(themeIds).size) {
      throw new BadRequestException('Thème inconnu ou désactivé.');
    }
    return themeIds;
  }

  /** Supprime (base et stockage) ceux des fichiers qui ne servent plus à aucun enseignement ni série. */
  private async purgeUnusedMedia(ids: string[]) {
    if (ids.length === 0) return;
    const rows = await this.prisma.mediaFile.findMany({
      where: {
        id: { in: ids },
        teachingsMedia: { none: {} },
        teachingsCover: { none: {} },
        seriesCover: { none: {} },
        status: { not: MediaStatus.PROCESSING },
      },
      select: {
        id: true,
        originalPath: true,
        streamPath: true,
        videoPath: true,
        thumbnailPath: true,
        thumbnailSquarePath: true,
        hlsPrefix: true,
        downloadPath: true,
      },
    });
    if (rows.length === 0) return;
    await this.prisma.mediaFile.deleteMany({
      where: { id: { in: rows.map((r) => r.id) } },
    });
    for (const m of rows) {
      const keys = [
        m.originalPath,
        m.streamPath,
        m.videoPath,
        m.thumbnailPath,
        m.thumbnailSquarePath,
        m.downloadPath,
        m.hlsPrefix,
      ].filter((k): k is string => !!k);
      for (const key of keys) {
        await (
          key.endsWith('/')
            ? this.storage.deletePrefix(key)
            : this.storage.delete(key)
        ).catch((error: unknown) =>
          this.logger.warn(`Fichier non supprimé (${key}) : ${String(error)}`),
        );
      }
    }
  }
}

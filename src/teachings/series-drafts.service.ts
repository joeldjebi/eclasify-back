import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessService } from '../access/access.service';
import {
  BranchRoleType,
  MediaKind,
  MediaStatus,
  Prisma,
  TeachingStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MAX_THEMES_PER_TEACHING } from '../themes/default-themes';
import {
  PublishSeriesDraftDto,
  SaveSeriesDraftDto,
  SeriesDraftDefaultsDto,
} from './dto/series-draft.dto';
import { isManager } from './teaching-access';

const episodeSelect = {
  id: true,
  title: true,
  description: true,
  language: true,
  episodeNumber: true,
  preacherId: true,
  mediaId: true,
  scheduledAt: true,
  status: true,
  themes: { select: { themeId: true } },
  media: {
    select: {
      id: true,
      kind: true,
      status: true,
      originalName: true,
      originalPath: true,
      sizeBytes: true,
      durationSec: true,
      error: true,
    },
  },
} satisfies Prisma.TeachingSelect;

type EpisodeRow = Prisma.TeachingGetPayload<{ select: typeof episodeSelect }>;

const seriesSelect = {
  id: true,
  title: true,
  description: true,
  type: true,
  language: true,
  coverId: true,
  isDraft: true,
  branchId: true,
  branch: {
    select: {
      id: true,
      name: true,
      isActive: true,
      organizationId: true,
      organization: {
        select: {
          id: true,
          verificationStatus: true,
          requireContentApproval: true,
        },
      },
    },
  },
} satisfies Prisma.SeriesSelect;

/**
 * Envoi groupé d'épisodes (assistant « Une série / un podcast » du back-office).
 *
 * Le brouillon est enregistré sur le serveur à chaque étape : les épisodes sont de vrais
 * enseignements DRAFT rattachés à la série (invisibles dans l'app), mis à jour à chaque
 * enregistrement grâce à leurs identifiants (pas de doublon). L'envoi final les fait passer
 * ensemble, en une transaction, en publié, programmé ou en attente de validation.
 */
@Injectable()
export class SeriesDraftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly storage: StorageService,
  ) {}

  // ── Lecture ─────────────────────────────────

  /** Mes envois groupés en cours dans l'organisation (encart « Brouillons en cours »). */
  async listMine(userId: string, organizationId: string) {
    const accessible = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (accessible.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à cette organisation.",
      );
    }
    const drafts = await this.prisma.seriesBatchDraft.findMany({
      where: { ownerId: userId, series: { branchId: { in: accessible } } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        createdSeries: true,
        updatedAt: true,
        series: {
          select: {
            id: true,
            title: true,
            type: true,
            isDraft: true,
            branch: { select: { id: true, name: true } },
          },
        },
        _count: {
          select: { teachings: { where: { status: TeachingStatus.DRAFT } } },
        },
      },
    });
    return drafts.map((d) => ({
      id: d.id,
      seriesId: d.series.id,
      seriesTitle: d.series.title,
      seriesType: d.series.type,
      seriesIsDraft: d.series.isDraft,
      branch: d.series.branch,
      createdSeries: d.createdSeries,
      episodeCount: d._count.teachings,
      updatedAt: d.updatedAt,
    }));
  }

  /** Mon brouillon pour cette série (null s'il n'y en a pas). */
  async get(userId: string, seriesId: string) {
    const series = await this.loadSeries(userId, seriesId);
    const draft = await this.prisma.seriesBatchDraft.findUnique({
      where: { seriesId_ownerId: { seriesId, ownerId: userId } },
    });
    if (!draft) return null;
    const episodes = await this.prisma.teaching.findMany({
      where: { batchDraftId: draft.id, status: TeachingStatus.DRAFT },
      orderBy: [{ episodeNumber: 'asc' }, { createdAt: 'asc' }],
      select: episodeSelect,
    });
    return this.presentDraft(draft, series, episodes);
  }

  // ── Enregistrement (à chaque « Suivant ») ──

  /**
   * Crée ou met à jour le brouillon : la liste reçue remplace celle du serveur (ordre,
   * titres, prédicateurs, dates prévues). Idempotent : renvoyer la même liste ne change rien.
   */
  async save(userId: string, seriesId: string, dto: SaveSeriesDraftDto) {
    const series = await this.loadSeries(userId, seriesId);
    const myRoles = await this.access.assertBranchRole(
      userId,
      series.branchId,
      PUBLISHER_ROLES,
    );
    if (!series.branch.isActive) {
      throw new BadRequestException('Cette branche est désactivée.');
    }
    const orgId = series.branch.organizationId;
    const episodes = dto.episodes;

    // Fichiers : un par épisode, audio ou vidéo du ministère, pas déjà dans un autre épisode
    const mediaIds = episodes.map((e) => e.mediaId);
    if (new Set(mediaIds).size !== mediaIds.length) {
      throw new BadRequestException(
        'Le même fichier apparaît dans deux épisodes : retirez le doublon.',
      );
    }
    const medias = await this.prisma.mediaFile.findMany({
      where: { id: { in: mediaIds } },
      select: { id: true, organizationId: true, kind: true },
    });
    episodes.forEach((e, i) => {
      const m = medias.find((x) => x.id === e.mediaId);
      if (
        !m ||
        m.organizationId !== orgId ||
        (m.kind !== MediaKind.AUDIO && m.kind !== MediaKind.VIDEO)
      ) {
        throw new BadRequestException(
          `Le fichier de l’épisode ${i + 1} n’est pas un audio ou une vidéo de votre ministère.`,
        );
      }
    });

    // Prédicateurs : moi, ou un autre prédicateur de la branche si je suis responsable
    const preacherIds = new Set(
      [dto.defaults?.preacherId, ...episodes.map((e) => e.preacherId)].filter(
        (id): id is string => Boolean(id) && id !== userId,
      ),
    );
    for (const preacherId of preacherIds) {
      if (!isManager(myRoles)) {
        throw new ForbiddenException(
          'Seul un responsable peut publier au nom d’un autre prédicateur.',
        );
      }
      const roles = await this.access.rolesOnBranch(
        preacherId,
        series.branchId,
      );
      if (!roles.some((r) => PUBLISHER_ROLES.includes(r))) {
        throw new BadRequestException(
          "Ce prédicateur n'a pas de rôle dans cette branche.",
        );
      }
    }

    // Thèmes actifs (ou déjà rattachés à l'épisode)
    const themeIds = new Set(
      [
        ...(dto.defaults?.themeIds ?? []),
        ...episodes.flatMap((e) => e.themeIds ?? []),
      ].filter(Boolean),
    );
    if (themeIds.size > 0) {
      const keptIds = episodes.map((e) => e.id).filter(Boolean) as string[];
      const found = await this.prisma.theme.count({
        where: {
          id: { in: [...themeIds] },
          OR: [
            { isActive: true },
            { teachings: { some: { teachingId: { in: keptIds } } } },
          ],
        },
      });
      if (found !== themeIds.size) {
        throw new BadRequestException('Thème inconnu ou désactivé.');
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const existingDraft = await tx.seriesBatchDraft.findUnique({
        where: { seriesId_ownerId: { seriesId, ownerId: userId } },
      });
      const defaults: SeriesDraftDefaultsDto =
        dto.defaults ??
        (existingDraft?.defaults as SeriesDraftDefaultsDto | null) ??
        {};
      const draft = existingDraft
        ? await tx.seriesBatchDraft.update({
            where: { id: existingDraft.id },
            data: {
              plan: dto.plan ? { ...dto.plan } : undefined,
              defaults: dto.defaults ? { ...dto.defaults } : undefined,
            },
          })
        : await tx.seriesBatchDraft.create({
            data: {
              seriesId,
              ownerId: userId,
              createdSeries: series.isDraft,
              plan: dto.plan ? { ...dto.plan } : undefined,
              defaults: dto.defaults ? { ...dto.defaults } : undefined,
            },
          });

      const current = await tx.teaching.findMany({
        where: { batchDraftId: draft.id },
        select: { id: true, status: true },
      });
      // Un épisode publié entre-temps depuis sa fiche quitte le brouillon
      const left = current.filter((t) => t.status !== TeachingStatus.DRAFT);
      if (left.length) {
        await tx.teaching.updateMany({
          where: { id: { in: left.map((t) => t.id) } },
          data: { batchDraftId: null },
        });
      }
      const drafts = new Set(
        current
          .filter((t) => t.status === TeachingStatus.DRAFT)
          .map((t) => t.id),
      );
      for (const e of episodes) {
        if (e.id && !drafts.has(e.id)) {
          throw new ConflictException(
            `L’épisode « ${e.title} » a déjà été envoyé ou supprimé : actualisez la page.`,
          );
        }
      }
      const kept = new Set(episodes.map((e) => e.id).filter(Boolean));
      const removed = [...drafts].filter((id) => !kept.has(id));
      if (removed.length) {
        await tx.teaching.deleteMany({
          where: { id: { in: removed }, status: TeachingStatus.DRAFT },
        });
      }

      // Même fichier déjà utilisé par un autre épisode de la série (hors brouillon)
      const reused = await tx.teaching.findFirst({
        where: {
          seriesId,
          mediaId: { in: mediaIds },
          NOT: { id: { in: [...kept] as string[] } },
        },
        select: { title: true },
      });
      if (reused) {
        throw new ConflictException(
          `Ce fichier est déjà l’épisode « ${reused.title} » de la série.`,
        );
      }

      // Numéros : à la suite des épisodes déjà envoyés
      const before = await tx.teaching.aggregate({
        where: {
          seriesId,
          OR: [{ batchDraftId: null }, { batchDraftId: { not: draft.id } }],
        },
        _max: { episodeNumber: true },
      });
      const base = before._max.episodeNumber ?? 0;

      const ids: { key?: string; id: string }[] = [];
      let created = 0;
      for (const [i, e] of episodes.entries()) {
        const themes = (e.themeIds ?? defaults.themeIds ?? []).slice(
          0,
          MAX_THEMES_PER_TEACHING,
        );
        const data = {
          title: e.title.trim(),
          description: e.description?.trim() || null,
          // Langue de l'épisode : la sienne, sinon celle de la série
          language: e.language ?? series.language,
          mediaId: e.mediaId,
          preacherId: e.preacherId ?? defaults.preacherId ?? userId,
          episodeNumber: base + i + 1,
          scheduledAt: e.scheduledAt ?? null,
        };
        if (e.id) {
          await tx.teaching.update({
            where: { id: e.id },
            data: {
              ...data,
              themes: {
                deleteMany: {},
                create: themes.map((themeId) => ({ themeId })),
              },
            },
          });
          ids.push({ key: e.key, id: e.id });
        } else {
          const t = await tx.teaching.create({
            data: {
              ...data,
              branchId: series.branchId,
              createdById: userId,
              seriesId,
              batchDraftId: draft.id,
              status: TeachingStatus.DRAFT,
              themes: themes.length
                ? { create: themes.map((themeId) => ({ themeId })) }
                : undefined,
            },
            select: { id: true },
          });
          ids.push({ key: e.key, id: t.id });
          created++;
        }
      }
      // Touche le brouillon (date du dernier enregistrement)
      const saved = await tx.seriesBatchDraft.update({
        where: { id: draft.id },
        data: { updatedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: 'series.draft_save',
          entityType: 'series',
          entityId: seriesId,
          data: {
            episodes: episodes.length,
            created,
            updated: episodes.length - created,
            removed: removed.length,
          },
        },
      });
      return { draft: saved, ids };
    });

    const rows = await this.prisma.teaching.findMany({
      where: { batchDraftId: result.draft.id, status: TeachingStatus.DRAFT },
      orderBy: [{ episodeNumber: 'asc' }, { createdAt: 'asc' }],
      select: episodeSelect,
    });
    const presented = await this.presentDraft(result.draft, series, rows);
    return {
      ...presented,
      episodes: presented.episodes.map((ep) => ({
        ...ep,
        key: result.ids.find((x) => x.id === ep.id)?.key ?? null,
      })),
    };
  }

  /**
   * Abandonner le brouillon : ses épisodes (brouillons) sont supprimés, et la série aussi si
   * elle avait été créée pour cet envoi et qu'elle est restée vide. Les fichiers restent dans la
   * médiathèque.
   */
  async discard(userId: string, seriesId: string) {
    const series = await this.loadSeries(userId, seriesId);
    const draft = await this.prisma.seriesBatchDraft.findUnique({
      where: { seriesId_ownerId: { seriesId, ownerId: userId } },
    });
    if (!draft) return { deletedEpisodes: 0, deletedSeries: false };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.teaching.deleteMany({
        where: { batchDraftId: draft.id, status: TeachingStatus.DRAFT },
      });
      await tx.seriesBatchDraft.delete({ where: { id: draft.id } });
      let deletedSeries = false;
      if (draft.createdSeries && series.isDraft) {
        const [left, others] = await Promise.all([
          tx.teaching.count({ where: { seriesId } }),
          tx.seriesBatchDraft.count({ where: { seriesId } }),
        ]);
        if (left === 0 && others === 0) {
          await tx.series.delete({ where: { id: seriesId } });
          deletedSeries = true;
        }
      }
      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: 'series.draft_discard',
          entityType: 'series',
          entityId: seriesId,
          data: { deletedEpisodes: count, deletedSeries },
        },
      });
      return { deletedEpisodes: count, deletedSeries };
    });
  }

  // ── Envoi final ─────────────────────────────

  /**
   * Envoie tous les épisodes du brouillon en une transaction : publiés (à la date prévue de
   * chacun, sinon tout de suite) ou, si l'église mère exige une validation et que je ne suis
   * pas administrateur, en attente de validation. Mêmes droits que la publication unitaire.
   * Un fichier encore en préparation n'empêche pas l'envoi : l'épisode apparaît dans l'app dès
   * que son fichier est prêt (le catalogue n'affiche que les audios prêts).
   */
  async publish(userId: string, seriesId: string, dto: PublishSeriesDraftDto) {
    const series = await this.loadSeries(userId, seriesId);
    const myRoles = await this.access.assertBranchRole(
      userId,
      series.branchId,
      PUBLISHER_ROLES,
    );
    const org = series.branch.organization;
    if (org.verificationStatus !== VerificationStatus.VERIFIED) {
      throw new ForbiddenException(
        'Le ministère doit être vérifié par Eclesify avant de publier.',
      );
    }
    if (!series.branch.isActive) {
      throw new BadRequestException('Cette branche est désactivée.');
    }
    const draft = await this.prisma.seriesBatchDraft.findUnique({
      where: { seriesId_ownerId: { seriesId, ownerId: userId } },
    });
    if (!draft) {
      throw new NotFoundException(
        'Aucun envoi en cours pour cette série : il a peut-être déjà été envoyé.',
      );
    }
    const episodes = await this.prisma.teaching.findMany({
      where: { batchDraftId: draft.id, status: TeachingStatus.DRAFT },
      orderBy: [{ episodeNumber: 'asc' }, { createdAt: 'asc' }],
      select: episodeSelect,
    });
    if (episodes.length === 0) {
      throw new BadRequestException(
        'Ajoutez au moins un épisode avant d’envoyer.',
      );
    }
    if (dto.expectedCount && dto.expectedCount !== episodes.length) {
      throw new ConflictException(
        'La liste des épisodes a changé entre-temps : vérifiez-la puis renvoyez.',
      );
    }
    const now = new Date();
    episodes.forEach((e, i) => {
      const n = i + 1;
      if (!e.media) {
        throw new BadRequestException(`Ajoutez le fichier de l’épisode ${n}.`);
      }
      if (e.media.status === MediaStatus.FAILED) {
        throw new BadRequestException(
          `Le fichier de l’épisode ${n} (« ${e.title} ») n’a pas pu être lu : remplacez-le.`,
        );
      }
      if (e.scheduledAt && e.scheduledAt <= now) {
        throw new BadRequestException(
          `La date de publication de l’épisode ${n} (« ${e.title} ») est passée : choisissez une nouvelle date.`,
        );
      }
    });

    const needsApproval =
      org.requireContentApproval && !myRoles.includes(BranchRoleType.ORG_ADMIN);

    const updated = await this.prisma.$transaction(async (tx) => {
      const rows: {
        id: string;
        title: string;
        episodeNumber: number | null;
        status: TeachingStatus;
        scheduledAt: Date | null;
        publishedAt: Date | null;
      }[] = [];
      for (const e of episodes) {
        const row = await tx.teaching.update({
          where: { id: e.id },
          data: needsApproval
            ? {
                status: TeachingStatus.PENDING_APPROVAL,
                scheduledAt: e.scheduledAt,
                reviewNote: null,
                batchDraftId: null,
              }
            : {
                status: TeachingStatus.PUBLISHED,
                scheduledAt: e.scheduledAt,
                publishedAt: e.scheduledAt ?? now,
                reviewNote: null,
                batchDraftId: null,
              },
          select: {
            id: true,
            title: true,
            episodeNumber: true,
            status: true,
            scheduledAt: true,
            publishedAt: true,
          },
        });
        rows.push(row);
      }
      await tx.series.update({
        where: { id: seriesId },
        data: { isDraft: false },
      });
      await tx.seriesBatchDraft.delete({ where: { id: draft.id } });
      await tx.auditLog.createMany({
        data: [
          ...rows.map((r) => ({
            actorId: userId,
            action: needsApproval ? 'teaching.submit' : 'teaching.publish',
            entityType: 'teaching',
            entityId: r.id,
            data: { seriesId, batch: true },
          })),
          {
            actorId: userId,
            action: needsApproval
              ? 'series.batch_submit'
              : 'series.batch_publish',
            entityType: 'series',
            entityId: seriesId,
            data: {
              count: rows.length,
              scheduled: rows.filter((r) => r.scheduledAt).length,
            },
          },
        ],
      });
      return rows;
    });

    return {
      seriesId,
      seriesTitle: series.title,
      seriesType: series.type,
      status: needsApproval
        ? TeachingStatus.PENDING_APPROVAL
        : TeachingStatus.PUBLISHED,
      count: updated.length,
      scheduledCount: updated.filter((r) => r.scheduledAt).length,
      episodes: updated.map((r) => {
        const media = episodes.find((e) => e.id === r.id)?.media;
        return {
          ...r,
          media: media
            ? {
                id: media.id,
                kind: media.kind,
                status: media.status,
                durationSec: media.durationSec,
              }
            : null,
        };
      }),
    };
  }

  // ── Outils ──────────────────────────────────

  /** Série accessible à un prédicateur ou responsable de sa branche. */
  private async loadSeries(userId: string, seriesId: string) {
    const series = await this.prisma.series.findUnique({
      where: { id: seriesId },
      select: seriesSelect,
    });
    if (!series) throw new NotFoundException('Série introuvable.');
    await this.access.assertBranchRole(
      userId,
      series.branchId,
      PUBLISHER_ROLES,
    );
    return series;
  }

  private async presentDraft(
    draft: {
      id: string;
      createdSeries: boolean;
      plan: Prisma.JsonValue;
      defaults: Prisma.JsonValue;
      updatedAt: Date;
    },
    series: Prisma.SeriesGetPayload<{ select: typeof seriesSelect }>,
    episodes: EpisodeRow[],
  ) {
    return {
      id: draft.id,
      createdSeries: draft.createdSeries,
      plan: draft.plan,
      defaults: draft.defaults,
      updatedAt: draft.updatedAt,
      series: {
        id: series.id,
        title: series.title,
        description: series.description,
        type: series.type,
        language: series.language,
        coverId: series.coverId,
        isDraft: series.isDraft,
        branchId: series.branchId,
        branchName: series.branch.name,
      },
      episodes: await Promise.all(
        episodes.map(async (e) => ({
          id: e.id,
          title: e.title,
          description: e.description,
          language: e.language,
          episodeNumber: e.episodeNumber,
          preacherId: e.preacherId,
          mediaId: e.mediaId,
          scheduledAt: e.scheduledAt,
          themeIds: e.themes.map((t) => t.themeId),
          media: e.media
            ? {
                id: e.media.id,
                kind: e.media.kind,
                status: e.media.status,
                originalName: e.media.originalName,
                sizeBytes: Number(e.media.sizeBytes),
                durationSec: e.media.durationSec,
                error: e.media.error,
                // Écoute avant envoi (lien temporaire vers le fichier d'origine)
                previewUrl: await this.storage.signedUrl(e.media.originalPath),
              }
            : null,
        })),
      ),
    };
  }
}

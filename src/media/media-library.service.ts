import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { deleteDubSourceMedia } from '../dubbing/dub-cleanup';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import {
  BranchRoleType,
  MediaKind,
  MediaStatus,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MediaLibraryQueryDto } from './dto/media-library-query.dto';
import { MediaProcessorService } from './media-processor.service';
import { PUBLISHER_ROLES } from './media.service';

/** Fichiers visibles dans la médiathèque (les justificatifs de vérification en sont exclus). */
const LIBRARY_KINDS: MediaKind[] = [
  MediaKind.AUDIO,
  MediaKind.VIDEO,
  MediaKind.IMAGE,
];

const usageSelect = {
  teachingsMedia: { select: { id: true, title: true, status: true } },
  teachingsCover: { select: { id: true, title: true, status: true } },
  seriesCover: { select: { id: true, title: true } },
  logoOf: { select: { id: true } },
} satisfies Prisma.MediaFileSelect;

const librarySelect = {
  id: true,
  kind: true,
  status: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  durationSec: true,
  error: true,
  hlsStatus: true,
  createdAt: true,
  updatedAt: true,
  uploadedBy: { select: { id: true, firstName: true, lastName: true } },
  ...usageSelect,
} satisfies Prisma.MediaFileSelect;

type LibraryRow = Prisma.MediaFileGetPayload<{ select: typeof librarySelect }>;

/** Un fichier est « utilisé » dès qu'un enseignement, une série, le logo, un avatar ou un justificatif le référence. */
const inUseWhere: Prisma.MediaFileWhereInput = {
  OR: [
    { teachingsMedia: { some: {} } },
    { teachingsCover: { some: {} } },
    { seriesCover: { some: {} } },
    { logoOf: { isNot: null } },
  ],
};

/**
 * Médiathèque du back-office : liste des fichiers envoyés (état du traitement, taille, durée,
 * utilisation), relance d'un traitement en échec et suppression d'un fichier inutilisé.
 */
@Injectable()
export class MediaLibraryService {
  private readonly logger = new Logger(MediaLibraryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly storage: StorageService,
    private readonly processor: MediaProcessorService,
    private readonly audit: AuditService,
  ) {}

  /** Rôles de publication de l'utilisateur dans l'organisation ; 403 s'il n'en a aucun. */
  private async publisherScope(userId: string, organizationId: string) {
    const roles = await this.prisma.branchRole.findMany({
      where: {
        userId,
        branch: { organizationId },
        role: { in: PUBLISHER_ROLES },
      },
      select: { role: true },
    });
    if (roles.length === 0) {
      throw new ForbiddenException(
        "Vous n'avez pas accès à la médiathèque de cette organisation.",
      );
    }
    const isOrgAdmin = roles.some((r) => r.role === BranchRoleType.ORG_ADMIN);
    const branchIds = isOrgAdmin
      ? []
      : await this.access.accessibleBranchIds(userId, organizationId);
    return { isOrgAdmin, branchIds };
  }

  /**
   * Un administrateur de l'organisation voit tous les fichiers ; les autres voient ceux
   * qu'ils ont envoyés et ceux des enseignements et séries de leurs branches.
   */
  private visibleWhere(
    userId: string,
    scope: { isOrgAdmin: boolean; branchIds: string[] },
  ): Prisma.MediaFileWhereInput {
    if (scope.isOrgAdmin) return {};
    const inBranches = { branchId: { in: scope.branchIds } };
    return {
      OR: [
        { uploadedById: userId },
        { teachingsMedia: { some: inBranches } },
        { teachingsCover: { some: inBranches } },
        { seriesCover: { some: inBranches } },
      ],
    };
  }

  private present(row: LibraryRow) {
    const {
      teachingsMedia,
      teachingsCover,
      seriesCover,
      logoOf,
      uploadedBy,
      ...rest
    } = row;
    const teachings = [...teachingsMedia, ...teachingsCover].filter(
      (t, i, all) => all.findIndex((x) => x.id === t.id) === i,
    );
    return {
      ...rest,
      uploadedBy,
      usage: {
        teachings,
        series: seriesCover,
        isLogo: Boolean(logoOf),
      },
      inUse: teachings.length > 0 || seriesCover.length > 0 || Boolean(logoOf),
    };
  }

  async list(
    userId: string,
    organizationId: string,
    query: MediaLibraryQueryDto,
  ) {
    const scope = await this.publisherScope(userId, organizationId);
    const base: Prisma.MediaFileWhereInput = {
      AND: [
        {
          organizationId,
          kind: query.kind ?? { in: LIBRARY_KINDS },
          // Enregistrements de doublage : gérés depuis le message, pas dans la médiathèque
          forDubbing: false,
        },
        this.visibleWhere(userId, scope),
        ...searchWords(query.search).map((w) => ({
          originalName: { contains: w, mode: 'insensitive' as const },
        })),
        query.inUse === true
          ? inUseWhere
          : query.inUse === false
            ? { NOT: inUseWhere }
            : {},
      ],
    };
    const where: Prisma.MediaFileWhereInput = {
      AND: [base, { status: query.status }],
    };
    const sort = query.sort ?? 'createdAt';
    const order = query.order ?? (sort === 'originalName' ? 'asc' : 'desc');
    const [rows, total, byStatus, size] = await Promise.all([
      this.prisma.mediaFile.findMany({
        where,
        select: librarySelect,
        orderBy: [
          sort === 'durationSec'
            ? { durationSec: { sort: order, nulls: 'last' } }
            : sort === 'originalName'
              ? { originalName: { sort: order, nulls: 'last' } }
              : { [sort]: order },
          { id: 'asc' },
        ],
        ...paginate(query),
      }),
      this.prisma.mediaFile.count({ where }),
      this.prisma.mediaFile.groupBy({
        by: ['status'],
        where: base,
        _count: true,
      }),
      this.prisma.mediaFile.aggregate({
        where: base,
        _sum: { sizeBytes: true },
      }),
    ]);
    const count = (status: MediaStatus) =>
      byStatus.find((s) => s.status === status)?._count ?? 0;
    return {
      items: rows.map((r) => this.present(r)),
      total,
      page: query.page,
      limit: query.limit,
      /** Effectifs par état et volume total (autres filtres appliqués) */
      counts: {
        ALL: byStatus.reduce((sum, s) => sum + s._count, 0),
        PROCESSING: count(MediaStatus.PROCESSING) + count(MediaStatus.UPLOADED),
        READY: count(MediaStatus.READY),
        FAILED: count(MediaStatus.FAILED),
      },
      totalBytes: Number(size._sum.sizeBytes ?? 0),
    };
  }

  /** Fichier modifiable : l'administrateur de l'organisation, ou la personne qui l'a envoyé. */
  private async loadManageable(userId: string, mediaId: string) {
    const media = await this.prisma.mediaFile.findUniqueOrThrow({
      where: { id: mediaId },
      select: {
        ...librarySelect,
        organizationId: true,
        uploadedById: true,
        forDubbing: true,
        originalPath: true,
        streamPath: true,
        videoPath: true,
        thumbnailPath: true,
        thumbnailSquarePath: true,
        hlsPrefix: true,
        downloadPath: true,
        avatarOf: { select: { id: true } },
        documents: { select: { id: true } },
      },
    });
    if (
      !media.organizationId ||
      !LIBRARY_KINDS.includes(media.kind) ||
      media.forDubbing
    ) {
      throw new ForbiddenException("Vous n'avez pas accès à ce fichier.");
    }
    const scope = await this.publisherScope(userId, media.organizationId);
    if (!scope.isOrgAdmin && media.uploadedById !== userId) {
      throw new ForbiddenException(
        "Seul l'administrateur du ministère ou la personne qui a envoyé ce fichier peut le gérer.",
      );
    }
    return media;
  }

  /** Relancer le traitement d'un audio ou d'une vidéo en échec. */
  async retry(userId: string, mediaId: string) {
    const media = await this.loadManageable(userId, mediaId);
    if (
      media.status !== MediaStatus.FAILED ||
      (media.kind !== MediaKind.AUDIO && media.kind !== MediaKind.VIDEO)
    ) {
      throw new BadRequestException(
        'Seul un audio ou une vidéo en échec peut être relancé.',
      );
    }
    const updated = await this.prisma.mediaFile.update({
      where: { id: mediaId },
      data: { status: MediaStatus.PROCESSING, error: null },
      select: librarySelect,
    });
    this.processor.enqueue(mediaId);
    await this.audit.log({
      actorId: userId,
      action: 'media.retry',
      entityType: 'media',
      entityId: mediaId,
      data: { organizationId: media.organizationId },
    });
    return this.present(updated);
  }

  /** Supprimer un fichier inutilisé (et ses versions compressées et recadrées). */
  async remove(userId: string, mediaId: string) {
    const media = await this.loadManageable(userId, mediaId);
    if (media.status === MediaStatus.PROCESSING) {
      throw new BadRequestException(
        'Ce fichier est en cours de traitement : réessayez dans quelques minutes.',
      );
    }
    const usedBy = [
      ...media.teachingsMedia.map((t) => `« ${t.title} »`),
      ...media.teachingsCover.map((t) => `« ${t.title} »`),
      ...media.seriesCover.map((s) => `la série « ${s.title} »`),
      ...(media.logoOf ? ['le logo du ministère'] : []),
      ...(media.avatarOf ? ['une photo de profil'] : []),
      ...(media.documents.length ? ['un justificatif'] : []),
    ];
    if (usedBy.length > 0) {
      throw new BadRequestException(
        `Ce fichier est utilisé par ${[...new Set(usedBy)].slice(0, 3).join(', ')}${usedBy.length > 3 ? '…' : ''} : retirez-le d'abord.`,
      );
    }
    // Doublages du message : enregistrements fournis par l'église (les pistes partent avec le média,
    // et leurs fichiers avec le dossier hls/)
    const dubSources = await this.prisma.dubTrack.findMany({
      where: { mediaId, sourceMediaId: { not: null } },
      select: { sourceMediaId: true },
    });
    await this.prisma.mediaFile.delete({ where: { id: mediaId } });
    await deleteDubSourceMedia(
      this.prisma,
      this.storage,
      dubSources.map((d) => d.sourceMediaId!),
    ).catch((error: unknown) =>
      this.logger.warn(
        `Enregistrements de doublage non supprimés : ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    const keys = [
      media.originalPath,
      media.streamPath,
      media.videoPath,
      media.thumbnailPath,
      media.thumbnailSquarePath,
    ].filter((k): k is string => Boolean(k));
    // HLS : dossier hls/ (segments, playlists) et fichier léger hors-ligne
    const hlsDeletions = [
      media.hlsPrefix
        ? this.storage.deletePrefix(media.hlsPrefix)
        : Promise.resolve(),
      media.downloadPath
        ? this.storage.delete(media.downloadPath)
        : Promise.resolve(),
    ].map((p) =>
      p.catch((error: unknown) =>
        this.logger.warn(
          `Fichiers HLS non supprimés du stockage : ${error instanceof Error ? error.message : String(error)}`,
        ),
      ),
    );
    await Promise.all([
      ...hlsDeletions,
      ...keys.map((key) =>
        this.storage
          .delete(key)
          .catch((error: unknown) =>
            this.logger.warn(
              `Fichier ${key} non supprimé du stockage : ${error instanceof Error ? error.message : String(error)}`,
            ),
          ),
      ),
    ]);
    await this.audit.log({
      actorId: userId,
      action: 'media.delete',
      entityType: 'media',
      entityId: mediaId,
      data: {
        organizationId: media.organizationId,
        originalName: media.originalName,
        kind: media.kind,
      },
    });
  }
}

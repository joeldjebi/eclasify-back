import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  PayloadTooLargeException,
} from '@nestjs/common';
import { open, rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AccessService } from '../access/access.service';
import {
  BranchRoleType,
  HlsStatus,
  MediaKind,
  MediaStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MediaProcessorService } from './media-processor.service';
import { matchesMagicBytes, MEDIA_RULES } from './media-rules';

export const PUBLISHER_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
  BranchRoleType.PREACHER,
];

export const mediaSelect = {
  id: true,
  kind: true,
  status: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  durationSec: true,
  videoPath: true,
  error: true,
  hlsStatus: true,
  createdAt: true,
} as const;

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly storage: StorageService,
    private readonly processor: MediaProcessorService,
  ) {}

  /** Enregistre un fichier envoyé depuis le back-office ; les audios partent en traitement. */
  async upload(
    userId: string,
    branchId: string,
    kind: MediaKind,
    file: Express.Multer.File | undefined,
    purpose?: 'DUBBING',
  ) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    try {
      if (purpose === 'DUBBING' && kind !== MediaKind.AUDIO) {
        throw new BadRequestException(
          'Un enregistrement de doublage doit être un fichier audio.',
        );
      }
      await this.access.assertBranchRole(userId, branchId, PUBLISHER_ROLES);
      const rules = MEDIA_RULES[kind];
      if (!rules)
        throw new BadRequestException('Type de fichier non pris en charge.');
      if (!rules.mimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          `Format non accepté pour ${kind} : ${file.mimetype}.`,
        );
      }
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException(
          `Fichier trop lourd : ${Math.round(rules.maxBytes / 1024 / 1024)} Mo maximum.`,
        );
      }
      if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }

      const branch = await this.prisma.branch.findUniqueOrThrow({
        where: { id: branchId },
        select: { organizationId: true },
      });
      const id = randomUUID();
      const ext = extname(file.originalname)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '');
      const key = `organizations/${branch.organizationId}/media/${id}/original${ext}`;
      await this.storage.put(key, file.path, file.mimetype);

      const media = await this.prisma.mediaFile.create({
        data: {
          id,
          kind,
          organizationId: branch.organizationId,
          uploadedById: userId,
          originalName: file.originalname.slice(0, 255),
          originalPath: key,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          status: needsProcessing(kind)
            ? MediaStatus.PROCESSING
            : MediaStatus.READY,
          forDubbing: purpose === 'DUBBING',
          hlsStatus:
            needsProcessing(kind) && this.processor.hlsEnabled && !purpose
              ? HlsStatus.PENDING
              : null,
        },
        select: mediaSelect,
      });
      if (needsProcessing(kind)) this.processor.enqueue(id);
      return media;
    } finally {
      await rm(file.path, { force: true });
    }
  }

  /** État d'un fichier (suivi du traitement), pour un membre de l'organisation ; lien d'aperçu pour une image. */
  async findOne(userId: string, mediaId: string) {
    const { originalPath, ...media } =
      await this.prisma.mediaFile.findUniqueOrThrow({
        where: { id: mediaId },
        select: { ...mediaSelect, organizationId: true, originalPath: true },
      });
    if (
      !media.organizationId ||
      (await this.access.accessibleBranchIds(userId, media.organizationId))
        .length === 0
    ) {
      throw new ForbiddenException("Vous n'avez pas accès à ce fichier.");
    }
    // Lien temporaire vers le fichier d'origine : aperçu de la pochette, écoute ou visionnage
    // avant publication dans le back-office (comme pour les épisodes d'un envoi groupé)
    return {
      ...media,
      previewUrl: await this.storage.signedUrl(originalPath),
    };
  }
}

/** L'audio et la vidéo sont compressés en arrière-plan avant d'être publiables. */
const needsProcessing = (kind: MediaKind) =>
  kind === MediaKind.AUDIO || kind === MediaKind.VIDEO;

export async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(16);
    await handle.read(buffer, 0, 16, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}

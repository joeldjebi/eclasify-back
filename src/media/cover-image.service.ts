import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { MediaKind } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { createImageVariants, createPosterVariant } from './cover-images';

/**
 * Prépare une image choisie comme couverture (enseignement ou série) :
 * versions carrée 1000×1000 et 16:9 1280×720 en JPEG, l'original étant conservé.
 */
@Injectable()
export class CoverImageService {
  private readonly logger = new Logger(CoverImageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Crée les versions si elles manquent (sans effet si elles existent déjà). */
  async ensureVariants(mediaId: string): Promise<void> {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        kind: true,
        originalPath: true,
        thumbnailPath: true,
        thumbnailSquarePath: true,
      },
    });
    if (!media || media.kind !== MediaKind.IMAGE) return;
    if (media.thumbnailPath && media.thumbnailSquarePath) return;
    let paths;
    try {
      paths = await createImageVariants(this.storage, media.originalPath);
    } catch (error) {
      this.logger.warn(
        `Couverture ${mediaId} illisible : ${
          error instanceof Error ? error.message.slice(0, 300) : String(error)
        }`,
      );
      throw new BadRequestException(
        'Image de couverture illisible ou corrompue : choisissez-en une autre.',
      );
    }
    await this.prisma.mediaFile.update({ where: { id: mediaId }, data: paths });
  }

  /** Crée l'affiche verticale (800×1200) d'une image si elle manque. */
  async ensurePoster(mediaId: string): Promise<void> {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: { kind: true, originalPath: true, thumbnailPosterPath: true },
    });
    if (!media || media.kind !== MediaKind.IMAGE || media.thumbnailPosterPath)
      return;
    let path: string;
    try {
      path = await createPosterVariant(this.storage, media.originalPath);
    } catch (error) {
      this.logger.warn(
        `Affiche ${mediaId} illisible : ${
          error instanceof Error ? error.message.slice(0, 300) : String(error)
        }`,
      );
      throw new BadRequestException(
        "Image de l'affiche illisible ou corrompue : choisissez-en une autre.",
      );
    }
    await this.prisma.mediaFile.update({
      where: { id: mediaId },
      data: { thumbnailPosterPath: path },
    });
  }
}

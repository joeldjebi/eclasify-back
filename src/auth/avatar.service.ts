import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AuditService } from '../common/audit/audit.service';
import { MediaKind, MediaStatus } from '../generated/prisma/client';
import { matchesMagicBytes, MEDIA_RULES } from '../media/media-rules';
import { readHead } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const run = promisify(execFile);

/** Côté de la photo de profil enregistrée (carrée), en pixels. */
export const AVATAR_SIZE = 512;

/** Photo de profil de l'utilisateur connecté (fidèle ou membre d'équipe). */
@Injectable()
export class AvatarService {
  private readonly logger = new Logger(AvatarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Enregistre une nouvelle photo : vérifiée (type, taille, signature), recadrée
   * au centre en carré 512 px et réencodée en JPEG (ce qui retire les métadonnées
   * EXIF, dont la position GPS). L'ancienne photo est supprimée.
   */
  async set(userId: string, file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-avatar-'));
    try {
      const rules = MEDIA_RULES[MediaKind.IMAGE];
      if (!rules.mimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          'Format non accepté : JPEG, PNG ou WebP uniquement.',
        );
      }
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException('Photo trop lourde : 5 Mo maximum.');
      }
      if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }

      const output = join(dir, 'avatar.jpg');
      try {
        await run('ffmpeg', [
          '-y',
          '-v',
          'error',
          '-i',
          file.path,
          '-vf',
          `crop='min(iw,ih)':'min(iw,ih)',scale=${AVATAR_SIZE}:${AVATAR_SIZE}`,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          output,
        ]);
      } catch {
        throw new BadRequestException('Image illisible ou corrompue.');
      }

      const id = randomUUID();
      const key = `users/${userId}/avatar/${id}.jpg`;
      await this.storage.put(key, output, 'image/jpeg');
      const { size } = await stat(output);

      const previous = await this.prisma
        .$transaction(async (tx) => {
          const user = await tx.user.findUniqueOrThrow({
            where: { id: userId },
            select: { avatar: { select: { id: true, originalPath: true } } },
          });
          await tx.mediaFile.create({
            data: {
              id,
              kind: MediaKind.IMAGE,
              uploadedById: userId,
              originalName: file.originalname.slice(0, 255),
              originalPath: key,
              mimeType: 'image/jpeg',
              sizeBytes: size,
              status: MediaStatus.READY,
            },
          });
          await tx.user.update({
            where: { id: userId },
            data: { avatarMediaId: id, avatarUrl: null },
          });
          return user.avatar;
        })
        .catch(async (error: unknown) => {
          // Pas de fichier orphelin si l'enregistrement échoue
          await this.storage.delete(key).catch(() => undefined);
          throw error;
        });
      await this.discard(previous);
      await this.audit.log({
        actorId: userId,
        action: 'profile.avatar',
        entityType: 'user',
        entityId: userId,
      });
    } finally {
      await rm(file.path, { force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Retire la photo de profil (retour aux initiales). */
  async remove(userId: string) {
    const previous = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { avatar: { select: { id: true, originalPath: true } } },
      });
      await tx.user.update({
        where: { id: userId },
        data: { avatarMediaId: null, avatarUrl: null },
      });
      return user.avatar;
    });
    await this.discard(previous);
    await this.audit.log({
      actorId: userId,
      action: 'profile.avatar_remove',
      entityType: 'user',
      entityId: userId,
    });
  }

  /** Supprime une ancienne photo (fichier et enregistrement) ; un échec n'est pas bloquant. */
  private async discard(media: { id: string; originalPath: string } | null) {
    if (!media) return;
    try {
      await this.prisma.mediaFile.delete({ where: { id: media.id } });
      await this.storage.delete(media.originalPath);
    } catch (error) {
      this.logger.warn(
        `Ancienne photo de profil non supprimée (${media.id}) : ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

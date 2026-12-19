import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { MediaKind, MediaStatus } from '../generated/prisma/client';
import { MediaProcessorService } from '../media/media-processor.service';
import { probeDurationSec } from '../media/probe';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  baseMime,
  TESTIMONY_MEDIA_LIMITS,
  TESTIMONY_MIME_TYPES,
  withinTestimonyDuration,
} from './testimony-rules';

export type TestimonyMediaFormat = 'VOICE' | 'VIDEO';

const kindOf = (format: TestimonyMediaFormat): MediaKind =>
  format === 'VOICE' ? MediaKind.AUDIO : MediaKind.VIDEO;

const mediaSelect = {
  id: true,
  kind: true,
  status: true,
  durationSec: true,
  sizeBytes: true,
  error: true,
} as const;

/** Champs lus pour présenter la note vocale ou la vidéo d'un témoignage. */
export const testimonyMediaSelect = {
  id: true,
  kind: true,
  status: true,
  durationSec: true,
  streamPath: true,
  videoPath: true,
} as const;

export type TestimonyMediaRow = {
  id: string;
  kind: MediaKind;
  status: MediaStatus;
  durationSec: number | null;
  streamPath: string | null;
  videoPath: string | null;
};

/** Notes vocales et vidéos de témoignage : envoi des fidèles, mêmes traitements ffmpeg que les médias. */
@Injectable()
export class TestimonyMediaService {
  private readonly logger = new Logger(TestimonyMediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly processor: MediaProcessorService,
  ) {}

  /**
   * Enregistre un fichier envoyé par un fidèle. Vérifie côté serveur le type, la taille et la
   * durée réelle (ffprobe, ou décodage pour les WebM de navigateur) avant de lancer la
   * compression en arrière-plan. Le fichier n'appartient à aucune église (absent de la médiathèque).
   */
  async upload(
    user: AuthUser,
    format: TestimonyMediaFormat,
    file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    try {
      const limits = TESTIMONY_MEDIA_LIMITS[format];
      const mime = baseMime(file.mimetype);
      if (!(TESTIMONY_MIME_TYPES[format] as readonly string[]).includes(mime)) {
        throw new BadRequestException(
          `Format non accepté pour ${format} : ${file.mimetype}.`,
        );
      }
      if (file.size > limits.maxBytes) {
        throw new PayloadTooLargeException(
          `Fichier trop lourd : ${Math.round(limits.maxBytes / 1024 / 1024)} Mo maximum.`,
        );
      }
      const duration = await probeDurationSec(file.path);
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }
      if (!withinTestimonyDuration(format, duration)) {
        throw new BadRequestException(
          format === 'VOICE'
            ? 'Votre note vocale dépasse 2 minutes. Raccourcissez-la puis réessayez.'
            : 'Votre vidéo dépasse 90 secondes. Raccourcissez-la puis réessayez.',
        );
      }

      const id = randomUUID();
      const ext = extname(file.originalname)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '');
      const key = `testimonies/${user.id}/${id}/original${ext}`;
      await this.storage.put(key, file.path, mime);
      const media = await this.prisma.mediaFile.create({
        data: {
          id,
          kind: kindOf(format),
          organizationId: null,
          uploadedById: user.id,
          forTestimony: true,
          originalName: file.originalname.slice(0, 255),
          originalPath: key,
          mimeType: mime,
          sizeBytes: file.size,
          durationSec: Math.max(1, Math.round(duration)),
          status: MediaStatus.PROCESSING,
        },
        select: mediaSelect,
      });
      this.processor.enqueue(id);
      return this.present(media);
    } finally {
      await rm(file.path, { force: true });
    }
  }

  private present(m: {
    id: string;
    kind: MediaKind;
    status: MediaStatus;
    durationSec: number | null;
    sizeBytes: bigint;
    error: string | null;
  }) {
    return {
      id: m.id,
      format: m.kind === MediaKind.AUDIO ? 'VOICE' : 'VIDEO',
      status: m.status,
      durationSec: m.durationSec,
      sizeBytes: Number(m.sizeBytes),
      error: m.error,
    };
  }

  /**
   * Fichier d'un témoignage tel que présenté aux clients : `url` temporaire (m4a pour la voix,
   * MP4 pour la vidéo), absente tant que la compression n'est pas terminée.
   */
  async presentMedia(m: TestimonyMediaRow | null | undefined) {
    if (!m) return null;
    const path = m.kind === MediaKind.AUDIO ? m.streamPath : m.videoPath;
    return {
      id: m.id,
      format:
        m.kind === MediaKind.AUDIO ? ('VOICE' as const) : ('VIDEO' as const),
      status: m.status,
      durationSec: m.durationSec,
      url:
        m.status === MediaStatus.READY && path
          ? await this.storage.signedUrl(path)
          : null,
    };
  }

  /**
   * Contrôle le fichier joint à un témoignage (prédication ou exaucement) : envoyé par ce fidèle,
   * du bon type, pas en échec, pas déjà joint à un autre témoignage. [owner] : le témoignage
   * en cours de modification (son propre fichier reste accepté).
   */
  async assertAttachable(
    userId: string,
    format: TestimonyMediaFormat,
    mediaId: string,
    owner: { testimonyId?: string; prayerTestimonyId?: string } = {},
  ) {
    const media = await this.prisma.mediaFile.findFirst({
      where: { id: mediaId, uploadedById: userId, forTestimony: true },
      select: {
        id: true,
        kind: true,
        status: true,
        testimonies: { select: { id: true } },
        prayerTestimony: { select: { id: true } },
      },
    });
    if (!media) throw new NotFoundException('Fichier introuvable.');
    if (media.kind !== kindOf(format)) {
      throw new BadRequestException(
        'Le fichier envoyé ne correspond pas au format choisi.',
      );
    }
    if (media.status === MediaStatus.FAILED) {
      throw new BadRequestException(
        'Ce fichier n’a pas pu être traité. Enregistrez-le de nouveau puis réessayez.',
      );
    }
    const elsewhere =
      media.testimonies.some((t) => t.id !== owner.testimonyId) ||
      (media.prayerTestimony !== null &&
        media.prayerTestimony.id !== owner.prayerTestimonyId);
    if (elsewhere) {
      throw new BadRequestException(
        'Ce fichier est déjà joint à un autre témoignage.',
      );
    }
  }

  /** État du traitement d'un de ses fichiers (PROCESSING, READY, FAILED). */
  async status(user: AuthUser, id: string) {
    const media = await this.prisma.mediaFile.findFirst({
      where: { id, uploadedById: user.id, forTestimony: true },
      select: mediaSelect,
    });
    if (!media) throw new NotFoundException('Fichier introuvable.');
    return this.present(media);
  }

  /** Supprime un fichier de témoignage (ligne et stockage), sans erreur si déjà parti. */
  async discard(mediaId: string | null | undefined) {
    if (!mediaId) return;
    try {
      const media = await this.prisma.mediaFile.findUnique({
        where: { id: mediaId },
        select: { id: true, forTestimony: true, originalPath: true },
      });
      if (!media?.forTestimony) return;
      await this.prisma.mediaFile.delete({ where: { id: media.id } });
      await this.storage.deletePrefix(
        media.originalPath.replace(/original[^/]*$/, ''),
      );
    } catch (error) {
      this.logger.warn(
        `Fichier de témoignage ${mediaId} non supprimé : ${
          error instanceof Error ? error.message.slice(0, 200) : String(error)
        }`,
      );
    }
  }
}

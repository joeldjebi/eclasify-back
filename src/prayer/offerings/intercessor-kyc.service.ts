import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { paginate } from '../../common/dto/pagination-query.dto';
import { searchWords } from '../../common/dto/sort-query';
import {
  MediaKind,
  MediaStatus,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';
import { matchesMagicBytes, MEDIA_RULES } from '../../media/media-rules';
import { readHead } from '../../media/media.service';
import { OfferingNotifier } from '../../payments/offering-notifier';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { PrayerCrypto } from '../prayer-crypto';
import {
  AdminKycQueryDto,
  ReviewKycDto,
  SubmitKycDto,
} from './dto/offerings.dto';

const run = promisify(execFile);

/** Plus grand côté du selfie enregistré, en pixels (réencodé en JPEG, sans métadonnées EXIF). */
export const SELFIE_MAX_SIDE = 1280;
/** Durée de validité du lien de lecture du selfie montré au Super Admin. */
export const SELFIE_URL_TTL_SECONDS = 120;

/** Numéro de pièce masqué : seuls les 4 derniers caractères restent visibles. */
export function maskIdNumber(value: string): string {
  const compact = value.replace(/\s+/g, '');
  if (compact.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(compact.length - 4, 8))}${compact.slice(-4)}`;
}

/** Une décision du Super Admin : seulement PENDING → VERIFIED/REJECTED, ou VERIFIED → REJECTED (révocation). */
export function kycTransitionFrom(
  to: VerificationStatus,
): VerificationStatus[] | null {
  if (to === VerificationStatus.VERIFIED) return [VerificationStatus.PENDING];
  if (to === VerificationStatus.REJECTED) {
    return [VerificationStatus.PENDING, VerificationStatus.VERIFIED];
  }
  return null;
}

const userSelect = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
} satisfies Prisma.UserSelect;

/**
 * Vérification d'identité d'un intercesseur (avant son premier retrait) : nom et prénoms, numéro de
 * pièce (chiffré AES-GCM au repos), selfie (image privée, jamais d'URL publique). Le Super Admin
 * est le seul à voir le numéro en clair et le selfie (lien signé court) ; chaque lecture est auditée.
 */
@Injectable()
export class IntercessorKycService {
  private readonly logger = new Logger(IntercessorKycService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly crypto: PrayerCrypto,
    private readonly audit: AuditService,
    private readonly notifier: OfferingNotifier,
  ) {}

  /** `GET /me/intercessor/kyc` : état de ma vérification (jamais le selfie, numéro masqué). */
  async getMine(user: AuthUser) {
    const profile = await this.prisma.intercessorProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, kyc: true },
    });
    if (!profile) {
      throw new NotFoundException(
        'Vous n’avez pas encore de profil d’intercesseur.',
      );
    }
    const k = profile.kyc;
    if (!k) return { status: null };
    return {
      status: k.status,
      fullName: k.fullName,
      idType: k.idType,
      idNumber: maskIdNumber(
        this.crypto.decryptKycNumber(profile.id, k.idNumberEnc),
      ),
      hasSelfie: k.selfieMediaId !== null,
      note: k.status === VerificationStatus.REJECTED ? k.note : null,
      submittedAt: k.submittedAt,
      reviewedAt: k.reviewedAt,
    };
  }

  /**
   * `POST /me/intercessor/kyc` (multipart : fullName, idType?, idNumber, fichier `selfie`). Première
   * soumission ou nouvelle soumission après un refus ; la demande repasse PENDING.
   */
  async submit(
    user: AuthUser,
    dto: SubmitKycDto,
    file: Express.Multer.File | undefined,
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-kyc-'));
    let key: string | null = null;
    try {
      const profile = await this.prisma.intercessorProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, status: true, kyc: { select: { status: true } } },
      });
      if (!profile) {
        throw new NotFoundException(
          'Vous n’avez pas encore de profil d’intercesseur.',
        );
      }
      if (profile.status !== VerificationStatus.VERIFIED) {
        throw new ForbiddenException(
          'Votre profil d’intercesseur doit être validé pour vérifier votre identité.',
        );
      }
      if (profile.kyc?.status === VerificationStatus.VERIFIED) {
        throw new ConflictException('Votre identité est déjà vérifiée.');
      }
      if (!file) throw new BadRequestException('Ajoutez votre selfie.');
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
      const output = join(dir, 'selfie.jpg');
      try {
        await run('ffmpeg', [
          '-y',
          '-v',
          'error',
          '-i',
          file.path,
          '-vf',
          `scale='min(${SELFIE_MAX_SIDE},iw)':'min(${SELFIE_MAX_SIDE},ih)':force_original_aspect_ratio=decrease`,
          '-frames:v',
          '1',
          '-q:v',
          '3',
          output,
        ]);
      } catch {
        throw new BadRequestException('Image illisible ou corrompue.');
      }
      const mediaId = randomUUID();
      key = `intercessors/${profile.id}/kyc/${mediaId}.jpg`;
      await this.storage.put(key, output, 'image/jpeg');
      const { size } = await stat(output);

      const idNumberEnc = this.crypto.encryptKycNumber(
        profile.id,
        dto.idNumber,
      );
      const previous = await this.prisma.$transaction(async (tx) => {
        const current = await tx.intercessorKyc.findUnique({
          where: { intercessorId: profile.id },
          select: {
            status: true,
            selfie: { select: { id: true, originalPath: true } },
          },
        });
        if (current?.status === VerificationStatus.VERIFIED) {
          throw new ConflictException('Votre identité est déjà vérifiée.');
        }
        await tx.mediaFile.create({
          data: {
            id: mediaId,
            kind: MediaKind.IMAGE,
            uploadedById: user.id,
            originalName: 'selfie.jpg',
            originalPath: key!,
            mimeType: 'image/jpeg',
            sizeBytes: size,
            status: MediaStatus.READY,
          },
        });
        const data = {
          fullName: dto.fullName,
          idType: dto.idType || null,
          idNumberEnc,
          selfieMediaId: mediaId,
          status: VerificationStatus.PENDING,
          note: null,
          submittedAt: new Date(),
          reviewedAt: null,
          reviewedById: null,
        };
        await tx.intercessorKyc.upsert({
          where: { intercessorId: profile.id },
          create: { intercessorId: profile.id, ...data },
          update: data,
        });
        return current?.selfie ?? null;
      });
      key = null; // enregistré : pas de nettoyage
      if (previous) {
        await this.prisma.mediaFile
          .delete({ where: { id: previous.id } })
          .then(() => this.storage.delete(previous.originalPath))
          .catch((error: unknown) =>
            this.logger.warn(`Ancien selfie non supprimé : ${String(error)}`),
          );
      }
      await this.audit.log({
        actorId: user.id,
        action: 'intercessor_kyc.submit',
        entityType: 'intercessor_profile',
        entityId: profile.id,
      });
      return this.getMine(user);
    } catch (error) {
      // Pas de fichier orphelin si l'enregistrement échoue
      if (key) await this.storage.delete(key).catch(() => undefined);
      throw error;
    } finally {
      if (file) await rm(file.path, { force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }

  /* ───────── Super Admin ───────── */

  async adminList(q: AdminKycQueryDto) {
    const words = searchWords(q.q);
    const where: Prisma.IntercessorKycWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      AND: words.map((w) => ({
        OR: [
          { fullName: { contains: w, mode: 'insensitive' as const } },
          {
            intercessor: {
              displayName: { contains: w, mode: 'insensitive' as const },
            },
          },
          {
            intercessor: {
              user: { email: { contains: w, mode: 'insensitive' as const } },
            },
          },
          { intercessor: { user: { phone: { contains: w } } } },
        ],
      })),
    };
    const [rows, total] = await Promise.all([
      this.prisma.intercessorKyc.findMany({
        where,
        // En attente d'abord (ordre de l'enum), les plus anciennes soumissions en premier
        orderBy: [{ status: 'asc' }, { submittedAt: 'asc' }],
        ...paginate(q),
        select: {
          id: true,
          status: true,
          fullName: true,
          idType: true,
          submittedAt: true,
          reviewedAt: true,
          intercessor: {
            select: {
              id: true,
              displayName: true,
              status: true,
              country: { select: { iso2: true, name: true } },
              user: { select: userSelect },
            },
          },
        },
      }),
      this.prisma.intercessorKyc.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status,
        fullName: r.fullName,
        idType: r.idType,
        submittedAt: r.submittedAt,
        reviewedAt: r.reviewedAt,
        intercessor: {
          id: r.intercessor.id,
          displayName: r.intercessor.displayName,
          status: r.intercessor.status,
          country: r.intercessor.country,
        },
        user: r.intercessor.user,
      })),
      total,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Détail : numéro de pièce en clair et selfie par lien signé court. Chaque lecture est auditée. */
  async adminDetail(actorId: string, id: string) {
    const k = await this.prisma.intercessorKyc.findUnique({
      where: { id },
      include: {
        selfie: { select: { originalPath: true } },
        reviewedBy: { select: userSelect },
        intercessor: {
          select: {
            id: true,
            displayName: true,
            status: true,
            country: { select: { iso2: true, name: true } },
            user: { select: userSelect },
          },
        },
      },
    });
    if (!k) throw new NotFoundException('Vérification d’identité introuvable.');
    await this.audit.log({
      actorId,
      action: 'intercessor_kyc.read',
      entityType: 'intercessor_kyc',
      entityId: id,
    });
    return {
      id: k.id,
      status: k.status,
      fullName: k.fullName,
      idType: k.idType,
      idNumber: this.crypto.decryptKycNumber(k.intercessorId, k.idNumberEnc),
      selfieUrl: k.selfie
        ? await this.storage.signedUrl(
            k.selfie.originalPath,
            SELFIE_URL_TTL_SECONDS,
          )
        : null,
      note: k.note,
      submittedAt: k.submittedAt,
      reviewedAt: k.reviewedAt,
      reviewedBy: k.reviewedBy,
      intercessor: {
        id: k.intercessor.id,
        displayName: k.intercessor.displayName,
        status: k.intercessor.status,
        country: k.intercessor.country,
      },
      user: k.intercessor.user,
    };
  }

  /** Décision : VERIFIED ou REJECTED (motif obligatoire au refus). */
  async review(actorId: string, id: string, dto: ReviewKycDto) {
    const from = kycTransitionFrom(dto.status);
    if (!from) {
      throw new BadRequestException('Choisissez « vérifié » ou « refusé ».');
    }
    const note = dto.note?.trim() || null;
    if (dto.status === VerificationStatus.REJECTED && !note) {
      throw new BadRequestException('Indiquez le motif du refus.');
    }
    const k = await this.prisma.intercessorKyc.findUnique({
      where: { id },
      select: { id: true, intercessor: { select: { userId: true } } },
    });
    if (!k) throw new NotFoundException('Vérification d’identité introuvable.');
    const moved = await this.prisma.intercessorKyc.updateMany({
      where: { id, status: { in: from } },
      data: {
        status: dto.status,
        note: dto.status === VerificationStatus.REJECTED ? note : null,
        reviewedAt: new Date(),
        reviewedById: actorId,
      },
    });
    if (moved.count === 0) {
      throw new ConflictException(
        'Cette vérification n’est plus dans l’état attendu : actualisez la page.',
      );
    }
    await this.audit.log({
      actorId,
      action: `intercessor_kyc.${dto.status.toLowerCase()}`,
      entityType: 'intercessor_kyc',
      entityId: id,
      data: note ? { note } : undefined,
    });
    void this.notifier.kycDecision(
      k.intercessor.userId,
      dto.status as 'VERIFIED' | 'REJECTED',
    );
    const done = await this.prisma.intercessorKyc.findUniqueOrThrow({
      where: { id },
      select: { id: true, status: true, note: true, reviewedAt: true },
    });
    return done;
  }
}

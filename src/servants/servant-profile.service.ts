import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { AppLanguage } from '../common/i18n/language';
import { maskIdNumber, prepareSelfie } from '../common/kyc/selfie';
import {
  MediaKind,
  MediaStatus,
  Prisma,
  ServantSuspensionReason,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrayerCrypto } from '../prayer/prayer-crypto';
import { PrismaService } from '../prisma/prisma.service';
import { profilePhotoSelect, profilePhotoUrl } from '../users/user-avatar';
import { StorageService } from '../storage/storage.service';
import {
  ApplyServantDto,
  ReportServantDto,
  SubmitServantKycDto,
  UpdateServantDto,
} from './dto/servant.dto';
import { ServantChannelService } from './servant-channel.service';
import { ServantChurchService } from './servant-church.service';
import {
  INVALID_LINK_MESSAGE,
  normalizeLinks,
  servantSlugBase,
  ServantLinks,
  statusAfterEdit,
} from './servant-rules';
import { presentType, servantTypeSelect } from './servant-types.service';

export const NO_SERVANT_PROFILE =
  'Vous n’avez pas encore de profil de serviteur.';

const profileSelect = {
  id: true,
  userId: true,
  slug: true,
  displayName: true,
  bio: true,
  ...profilePhotoSelect,
  city: true,
  links: true,
  status: true,
  verificationNote: true,
  verifiedAt: true,
  suspendedAt: true,
  suspensionReason: true,
  reactivationRequestedAt: true,
  profileUpdatedAt: true,
  createdAt: true,
  type: { select: servantTypeSelect },
  country: { select: { iso2: true, name: true, nameEn: true } },
  churchOrganization: { select: { id: true, name: true } },
  kyc: { select: { status: true, note: true } },
  _count: { select: { follows: true } },
} satisfies Prisma.ServantProfileSelect;

type ProfileRow = Prisma.ServantProfileGetPayload<{
  select: typeof profileSelect;
}>;

/** État de l'identité : propre au serviteur, ou reprise de son identité d'intercesseur vérifiée. */
export type ServantIdentity = {
  status: VerificationStatus | null;
  source: 'SERVANT' | 'INTERCESSOR' | null;
  note: string | null;
};

/** Côté fidèle : demande de profil de serviteur, identité, modification, réactivation. */
@Injectable()
export class ServantProfileService {
  private readonly logger = new Logger(ServantProfileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly crypto: PrayerCrypto,
    private readonly church: ServantChurchService,
    private readonly channels: ServantChannelService,
  ) {}

  /**
   * `GET /me/servant/eligibility` : l'app sait d'avance quoi montrer (bouton « Devenir serviteur »,
   * renvoi vers pro.eclesify.com, ou accès à son espace).
   */
  async eligibility(user: AuthUser) {
    const [profile, church] = await Promise.all([
      this.prisma.servantProfile.findUnique({
        where: { userId: user.id },
        select: { status: true },
      }),
      this.church.preachingChurch(user.id),
    ]);
    return {
      hasProfile: profile !== null,
      status: profile?.status ?? null,
      // Une personne qui dirige une église ou y prêche passe par son ministère
      church,
      canApply: profile === null && church === null,
    };
  }

  async apply(user: AuthUser, dto: ApplyServantDto, lang: AppLanguage) {
    const existing = await this.prisma.servantProfile.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Vous avez déjà un profil de serviteur.');
    }
    await this.assertNoChurch(user.id);
    const author = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { countryId: true },
    });
    if (!author.countryId) {
      throw new BadRequestException(
        'Renseignez votre pays dans votre profil pour devenir serviteur.',
      );
    }
    const type = await this.activeType(dto.typeId);
    const links = this.links(dto.links);
    // Photo : selfie du compte (`dto.photoUrl` éventuel ignoré)
    const slug = await this.freeSlug(
      servantSlugBase(type.name, dto.displayName),
    );
    let created: ProfileRow;
    try {
      created = await this.prisma.servantProfile.create({
        data: {
          userId: user.id,
          typeId: type.id,
          slug,
          displayName: dto.displayName,
          bio: dto.bio,
          city: dto.city || null,
          links: links ?? Prisma.DbNull,
          countryId: author.countryId,
          noChurchDeclaredAt: new Date(),
        },
        select: profileSelect,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Vous avez déjà un profil de serviteur.');
      }
      throw error;
    }
    await this.audit.log({
      actorId: user.id,
      action: 'servant.apply',
      entityType: 'servant_profile',
      entityId: created.id,
      data: { type: type.slug },
    });
    return this.present(created, lang);
  }

  async getMine(user: AuthUser, lang: AppLanguage) {
    return this.present(await this.mine(user.id), lang);
  }

  /**
   * Modifier son profil. Nom ou type modifié : repasse en validation (page masquée le temps de la
   * vérification). Profil refusé corrigé : repasse en attente. Profil suspendu : non modifiable.
   */
  async update(user: AuthUser, dto: UpdateServantDto, lang: AppLanguage) {
    const current = await this.mine(user.id);
    const typeChanged =
      dto.typeId !== undefined && dto.typeId !== current.type.id;
    const nameChanged =
      dto.displayName !== undefined && dto.displayName !== current.displayName;
    const next = statusAfterEdit(current.status, typeChanged || nameChanged);
    if (next === null) {
      throw new ForbiddenException(
        'Votre profil de serviteur est suspendu : il ne peut pas être modifié.',
      );
    }
    if (next === VerificationStatus.PENDING) {
      // Repasser en attente : la règle « sans église » est vérifiée à nouveau
      await this.assertNoChurch(user.id);
    }
    const data: Prisma.ServantProfileUpdateInput = {
      profileUpdatedAt: new Date(),
      status: next,
    };
    if (next !== current.status) data.verificationNote = null;
    if (typeChanged) {
      const type = await this.activeType(dto.typeId!);
      data.type = { connect: { id: type.id } };
    }
    if (dto.displayName !== undefined) data.displayName = dto.displayName;
    if (dto.bio !== undefined) data.bio = dto.bio;
    if (dto.city !== undefined) data.city = dto.city || null;
    if (dto.links !== undefined) {
      data.links = this.links(dto.links) ?? Prisma.DbNull;
    }
    // La chaîne suit le profil (nom recopié ; contenus masqués si le profil repasse en validation)
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.servantProfile.update({
        where: { id: current.id },
        data,
        select: profileSelect,
      });
      await this.channels.syncChannel(tx, current.id);
      return row;
    });
    await this.audit.log({
      actorId: user.id,
      action: 'servant.update',
      entityType: 'servant_profile',
      entityId: current.id,
      data: {
        fields: Object.keys(dto),
        from: current.status,
        status: next,
      },
    });
    return this.present(updated, lang);
  }

  /**
   * Après une suspension automatique (la personne prêchait dans une église) : une fois qu'elle n'a
   * plus d'église, elle demande la réactivation ; le profil repasse en attente de validation.
   */
  async requestReactivation(user: AuthUser, lang: AppLanguage) {
    const current = await this.mine(user.id);
    if (
      current.status !== VerificationStatus.SUSPENDED ||
      current.suspensionReason !== ServantSuspensionReason.CHURCH_ROLE
    ) {
      throw new ConflictException(
        'La réactivation ne concerne que les profils suspendus parce que vous prêchiez dans une église.',
      );
    }
    await this.assertNoChurch(user.id);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.servantProfile.update({
        where: { id: current.id },
        data: {
          status: VerificationStatus.PENDING,
          verificationNote: null,
          suspendedAt: null,
          suspensionReason: null,
          churchOrganizationId: null,
          reactivationRequestedAt: new Date(),
        },
        select: profileSelect,
      });
      await this.channels.syncChannel(tx, current.id);
      return row;
    });
    await this.audit.log({
      actorId: user.id,
      action: 'servant.reactivation_request',
      entityType: 'servant_profile',
      entityId: current.id,
    });
    return this.present(updated, lang);
  }

  /* ───────── Identité ───────── */

  /** `GET /me/servant/kyc` : état de ma vérification (jamais le selfie, numéro masqué). */
  async getMyKyc(user: AuthUser) {
    const profile = await this.prisma.servantProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, kyc: true },
    });
    if (!profile) throw new NotFoundException(NO_SERVANT_PROFILE);
    const identity = await this.identityOf(user.id, profile.kyc);
    const k = profile.kyc;
    return {
      ...identity,
      fullName: k?.fullName ?? null,
      idType: k?.idType ?? null,
      idNumber: k
        ? maskIdNumber(
            this.crypto.decryptServantKycNumber(profile.id, k.idNumberEnc),
          )
        : null,
      hasSelfie: k?.selfieMediaId != null,
      submittedAt: k?.submittedAt ?? null,
      reviewedAt: k?.reviewedAt ?? null,
    };
  }

  /**
   * `POST /me/servant/kyc` (multipart : fullName, idType?, idNumber, fichier `selfie`). Avant la
   * validation du profil ; nouvelle soumission possible après un refus.
   */
  async submitKyc(
    user: AuthUser,
    dto: SubmitServantKycDto,
    file: Express.Multer.File | undefined,
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-servant-kyc-'));
    let key: string | null = null;
    try {
      const profile = await this.prisma.servantProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, status: true, kyc: { select: { status: true } } },
      });
      if (!profile) throw new NotFoundException(NO_SERVANT_PROFILE);
      const identity = await this.identityOf(user.id, profile.kyc);
      if (identity.status === VerificationStatus.VERIFIED) {
        throw new ConflictException('Votre identité est déjà vérifiée.');
      }
      if (profile.status === VerificationStatus.SUSPENDED) {
        throw new ForbiddenException(
          'Votre profil de serviteur est suspendu : il ne peut pas être modifié.',
        );
      }
      const selfie = await prepareSelfie(file, dir);
      const mediaId = randomUUID();
      key = `servants/${profile.id}/kyc/${mediaId}.jpg`;
      await this.storage.put(key, selfie.path, 'image/jpeg');
      const idNumberEnc = this.crypto.encryptServantKycNumber(
        profile.id,
        dto.idNumber,
      );
      const previous = await this.prisma.$transaction(async (tx) => {
        const current = await tx.servantKyc.findUnique({
          where: { servantId: profile.id },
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
            sizeBytes: selfie.size,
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
        await tx.servantKyc.upsert({
          where: { servantId: profile.id },
          create: { servantId: profile.id, ...data },
          update: data,
        });
        // Profil refusé qui renvoie son identité : il repasse en attente (la chaîne, s'il en a une,
        // reste SUSPENDED : REJECTED et PENDING sont tous deux masqués)
        if (profile.status === VerificationStatus.REJECTED) {
          await tx.servantProfile.update({
            where: { id: profile.id },
            data: {
              status: VerificationStatus.PENDING,
              verificationNote: null,
            },
          });
        }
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
        action: 'servant_kyc.submit',
        entityType: 'servant_profile',
        entityId: profile.id,
      });
      return this.getMyKyc(user);
    } catch (error) {
      if (key) await this.storage.delete(key).catch(() => undefined);
      throw error;
    } finally {
      if (file) await rm(file.path, { force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Identité du serviteur, ou celle de son profil d'intercesseur si elle est déjà vérifiée. */
  async identityOf(
    userId: string,
    kyc: { status: VerificationStatus; note?: string | null } | null,
  ): Promise<ServantIdentity> {
    if (kyc?.status === VerificationStatus.VERIFIED) {
      return { status: kyc.status, source: 'SERVANT', note: null };
    }
    const intercessor = await this.prisma.intercessorKyc.findFirst({
      where: { intercessor: { userId }, status: VerificationStatus.VERIFIED },
      select: { id: true },
    });
    if (intercessor) {
      return {
        status: VerificationStatus.VERIFIED,
        source: 'INTERCESSOR',
        note: null,
      };
    }
    if (kyc) {
      return {
        status: kyc.status,
        source: 'SERVANT',
        note:
          kyc.status === VerificationStatus.REJECTED
            ? (kyc.note ?? null)
            : null,
      };
    }
    return { status: null, source: null, note: null };
  }

  /* ───────── Abonnements et signalements ───────── */

  async follow(user: AuthUser, servantId: string) {
    const servant = await this.visible(servantId);
    if (servant.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous suivre vous-même.',
      );
    }
    await this.prisma.servantFollow.upsert({
      where: { userId_servantId: { userId: user.id, servantId } },
      create: { userId: user.id, servantId },
      update: {},
    });
    return { following: true, followers: await this.followers(servantId) };
  }

  async unfollow(user: AuthUser, servantId: string) {
    await this.prisma.servantFollow.deleteMany({
      where: { userId: user.id, servantId },
    });
    return { following: false, followers: await this.followers(servantId) };
  }

  async report(user: AuthUser, servantId: string, dto: ReportServantDto) {
    const servant = await this.prisma.servantProfile.findUnique({
      where: { id: servantId },
      select: { id: true, userId: true },
    });
    if (!servant) throw new NotFoundException('Serviteur introuvable.');
    if (servant.userId === user.id) {
      throw new BadRequestException(
        'Vous ne pouvez pas vous signaler vous-même.',
      );
    }
    try {
      await this.prisma.servantReport.create({
        data: { servantId, reporterId: user.id, reason: dto.reason },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Vous avez déjà signalé ce serviteur.');
      }
      throw error;
    }
    await this.audit.log({
      actorId: user.id,
      action: 'servant.report',
      entityType: 'servant_profile',
      entityId: servantId,
    });
    return { reported: true };
  }

  /* ───────── Outils ───────── */

  private async mine(userId: string): Promise<ProfileRow> {
    const profile = await this.prisma.servantProfile.findUnique({
      where: { userId },
      select: profileSelect,
    });
    if (!profile) throw new NotFoundException(NO_SERVANT_PROFILE);
    return profile;
  }

  private async visible(servantId: string) {
    const servant = await this.prisma.servantProfile.findFirst({
      where: { id: servantId, status: VerificationStatus.VERIFIED },
      select: { id: true, userId: true },
    });
    if (!servant) throw new NotFoundException('Serviteur introuvable.');
    return servant;
  }

  private followers(servantId: string) {
    return this.prisma.servantFollow.count({ where: { servantId } });
  }

  private async assertNoChurch(userId: string) {
    const church = await this.church.preachingChurch(userId);
    if (church) {
      throw new ForbiddenException(
        `Vous prêchez dans l’église ${church.name} : votre ministère passe par cette église, sur pro.eclesify.com.`,
      );
    }
  }

  private async activeType(typeId: string) {
    const type = await this.prisma.servantType.findFirst({
      where: { id: typeId, isActive: true },
      select: { id: true, slug: true, name: true },
    });
    if (!type) {
      throw new BadRequestException(
        'Ce type de ministère n’est plus proposé. Choisissez-en un autre.',
      );
    }
    return type;
  }

  private links(raw: unknown): ServantLinks | null {
    try {
      return normalizeLinks(raw);
    } catch {
      throw new BadRequestException(INVALID_LINK_MESSAGE);
    }
  }

  /** Adresse libre : « prophete-jean-k », puis « prophete-jean-k-2 »… */
  private async freeSlug(base: string) {
    const taken = new Set(
      (
        await this.prisma.servantProfile.findMany({
          where: { slug: { startsWith: base } },
          select: { slug: true },
        })
      ).map((p) => p.slug),
    );
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  private async present(p: ProfileRow, lang: AppLanguage) {
    const identity = await this.identityOf(p.userId, p.kyc);
    const closed =
      p.status === VerificationStatus.REJECTED ||
      p.status === VerificationStatus.SUSPENDED;
    return {
      id: p.id,
      slug: p.slug,
      type: presentType(p.type, lang),
      displayName: p.displayName,
      bio: p.bio,
      photoUrl: await profilePhotoUrl(this.storage, p),
      city: p.city,
      links: (p.links as ServantLinks | null) ?? {},
      country: {
        iso2: p.country.iso2,
        name:
          lang === 'en' ? (p.country.nameEn ?? p.country.name) : p.country.name,
      },
      status: p.status,
      verificationNote: closed ? p.verificationNote : null,
      suspensionReason: p.suspensionReason,
      // Église qui a mis fin au profil solo (suspension automatique)
      church: p.churchOrganization,
      canRequestReactivation:
        p.status === VerificationStatus.SUSPENDED &&
        p.suspensionReason === ServantSuspensionReason.CHURCH_ROLE,
      reactivationRequestedAt: p.reactivationRequestedAt,
      verifiedAt: p.verifiedAt,
      suspendedAt: p.suspendedAt,
      profileUpdatedAt: p.profileUpdatedAt,
      createdAt: p.createdAt,
      identity,
      stats: { followers: p._count.follows },
    };
  }
}

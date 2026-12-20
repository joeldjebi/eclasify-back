import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import { SELFIE_URL_TTL_SECONDS } from '../common/kyc/selfie';
import {
  Prisma,
  ServantSuspensionReason,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrayerCrypto } from '../prayer/prayer-crypto';
import { idTypeLabel } from '../common/kyc/id-types';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotifyService } from '../push/push-notify.service';
import { StorageService } from '../storage/storage.service';
import { profilePhotoUrl } from '../users/user-avatar';
import { AdminServantsQueryDto, SetServantStatusDto } from './dto/servant.dto';
import { ServantChannelService } from './servant-channel.service';
import { ServantChurchService } from './servant-church.service';
import { ServantProfileService } from './servant-profile.service';
import {
  looksLikeSameName,
  nameWords,
  PREACHING_ROLES,
  SERVANT_STATUS_TRANSITIONS,
  ServantLinks,
} from './servant-rules';

const userSelect = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
} satisfies Prisma.UserSelect;

/** Chemin du selfie du compte (photo du serviteur). */
const avatarPath = {
  avatar: { select: { originalPath: true } },
} satisfies Prisma.UserSelect;

/** Console Super Admin (en français) : demandes, identité, décisions, signalements. */
@Injectable()
export class AdminServantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly crypto: PrayerCrypto,
    private readonly church: ServantChurchService,
    private readonly channels: ServantChannelService,
    private readonly profiles: ServantProfileService,
    private readonly push: PushNotifyService,
  ) {}

  async list(q: AdminServantsQueryDto) {
    const words = searchWords(q.q);
    const where: Prisma.ServantProfileWhereInput = {
      status: q.status,
      typeId: q.typeId,
      country: q.country ? { iso2: q.country.toUpperCase() } : undefined,
      reports: q.reported ? { some: {} } : undefined,
      AND: words.map((w) => ({
        OR: [
          { displayName: { contains: w, mode: 'insensitive' as const } },
          {
            user: { firstName: { contains: w, mode: 'insensitive' as const } },
          },
          { user: { lastName: { contains: w, mode: 'insensitive' as const } } },
          { user: { phone: { contains: w } } },
          { kyc: { fullName: { contains: w, mode: 'insensitive' as const } } },
        ],
      })),
    };
    const [rows, total, byStatus] = await Promise.all([
      this.prisma.servantProfile.findMany({
        where,
        // Les plus anciennes demandes d'abord en attente ; sinon les plus récentes
        orderBy:
          q.status === VerificationStatus.PENDING
            ? [{ createdAt: 'asc' }, { id: 'asc' }]
            : [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(q),
        select: {
          id: true,
          slug: true,
          displayName: true,
          city: true,
          status: true,
          suspensionReason: true,
          reactivationRequestedAt: true,
          profileUpdatedAt: true,
          createdAt: true,
          verifiedAt: true,
          type: { select: { id: true, slug: true, name: true } },
          country: { select: { iso2: true, name: true } },
          user: { select: { ...userSelect, ...avatarPath } },
          kyc: { select: { status: true } },
          _count: { select: { reports: true, follows: true } },
        },
      }),
      this.prisma.servantProfile.count({ where }),
      this.prisma.servantProfile.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);
    const counts = { PENDING: 0, VERIFIED: 0, REJECTED: 0, SUSPENDED: 0 };
    for (const g of byStatus) counts[g.status] = g._count._all;
    return {
      items: await Promise.all(
        rows.map(async ({ _count, kyc, user: { avatar, ...user }, ...r }) => ({
          ...r,
          user,
          photoUrl: await profilePhotoUrl(this.storage, { user: { avatar } }),
          identity: await this.profiles.identityOf(user.id, kyc),
          reportsCount: _count.reports,
          followers: _count.follows,
        })),
      ),
      total,
      counts,
      page: q.page,
      limit: q.limit,
    };
  }

  /**
   * Fiche complète : numéro de pièce en clair et selfie (lien signé court), homonymes parmi les
   * prédicateurs d'église, église actuelle éventuelle, signalements. Lecture auditée.
   */
  async findOne(actorId: string, id: string) {
    const p = await this.prisma.servantProfile.findUnique({
      where: { id },
      include: {
        type: { select: { id: true, slug: true, name: true } },
        country: { select: { iso2: true, name: true } },
        user: { select: { ...userSelect, ...avatarPath } },
        churchOrganization: { select: { id: true, name: true } },
        kyc: {
          include: {
            selfie: { select: { originalPath: true } },
            reviewedBy: { select: userSelect },
          },
        },
        reports: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            reason: true,
            createdAt: true,
            reporter: { select: { id: true, firstName: true, lastName: true } },
          },
        },
        _count: { select: { follows: true } },
      },
    });
    if (!p) throw new NotFoundException('Serviteur introuvable.');
    await this.audit.log({
      actorId,
      action: 'servant.read',
      entityType: 'servant_profile',
      entityId: id,
    });
    const [identity, currentChurch, similar] = await Promise.all([
      this.profiles.identityOf(p.userId, p.kyc),
      this.church.preachingChurch(p.userId),
      this.similarPreachers(p.userId, [
        p.displayName,
        p.kyc?.fullName,
        p.user.firstName,
        p.user.lastName,
      ]),
    ]);
    const k = p.kyc;
    return {
      id: p.id,
      slug: p.slug,
      displayName: p.displayName,
      bio: p.bio,
      photoUrl: await profilePhotoUrl(this.storage, p),
      city: p.city,
      links: (p.links as ServantLinks | null) ?? {},
      status: p.status,
      verificationNote: p.verificationNote,
      verifiedAt: p.verifiedAt,
      suspendedAt: p.suspendedAt,
      suspensionReason: p.suspensionReason,
      reactivationRequestedAt: p.reactivationRequestedAt,
      noChurchDeclaredAt: p.noChurchDeclaredAt,
      profileUpdatedAt: p.profileUpdatedAt,
      createdAt: p.createdAt,
      type: p.type,
      country: p.country,
      user: {
        id: p.user.id,
        firstName: p.user.firstName,
        lastName: p.user.lastName,
        phone: p.user.phone,
        email: p.user.email,
      },
      followers: p._count.follows,
      // Église qui a provoqué une suspension automatique
      suspendedForChurch: p.churchOrganization,
      // Église où la personne dirige ou prêche aujourd'hui (empêche la validation)
      currentChurch,
      identity,
      kyc: k
        ? {
            id: k.id,
            status: k.status,
            fullName: k.fullName,
            idType: k.idType,
            idTypeLabel: idTypeLabel(k.idType),
            idNumber: this.crypto.decryptServantKycNumber(p.id, k.idNumberEnc),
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
          }
        : null,
      similarPreachers: similar,
      reports: p.reports,
    };
  }

  /**
   * Valider, refuser, suspendre ou réactiver. Valider exige une identité (envoyée ou déjà vérifiée
   * comme intercesseur) et que la personne ne prêche dans aucune église ; l'identité en attente est
   * validée en même temps. Le type peut être corrigé au passage.
   */
  async setStatus(actorId: string, id: string, dto: SetServantStatusDto) {
    const p = await this.prisma.servantProfile.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        status: true,
        kyc: { select: { id: true, status: true, note: true } },
      },
    });
    if (!p) throw new NotFoundException('Serviteur introuvable.');
    if (!SERVANT_STATUS_TRANSITIONS[p.status].includes(dto.status)) {
      throw new ConflictException(
        'Ce changement de statut n’est pas possible.',
      );
    }
    const verify = dto.status === VerificationStatus.VERIFIED;
    if (verify) {
      const identity = await this.profiles.identityOf(p.userId, p.kyc);
      if (
        identity.status !== VerificationStatus.VERIFIED &&
        identity.status !== VerificationStatus.PENDING
      ) {
        throw new ConflictException(
          'Identité manquante ou refusée : attendez que le serviteur envoie sa pièce et son selfie.',
        );
      }
      const church = await this.church.preachingChurch(p.userId);
      if (church) {
        throw new ConflictException(
          `Cette personne dirige ou prêche dans l’église ${church.name} : elle passe par son ministère, pas par un profil solo.`,
        );
      }
    }
    if (dto.typeId) {
      const type = await this.prisma.servantType.findUnique({
        where: { id: dto.typeId },
        select: { id: true },
      });
      if (!type) throw new BadRequestException('Type introuvable.');
    }
    const now = new Date();
    const suspended = dto.status === VerificationStatus.SUSPENDED;
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.servantProfile.updateMany({
        where: { id, status: p.status },
        data: {
          status: dto.status,
          verificationNote: verify ? null : (dto.note ?? null),
          verifiedAt: verify ? now : undefined,
          suspendedAt: suspended ? now : null,
          suspensionReason: suspended ? ServantSuspensionReason.ADMIN : null,
          churchOrganizationId: verify ? null : undefined,
          reactivationRequestedAt: verify ? null : undefined,
          typeId: dto.typeId,
        },
      });
      if (moved.count === 0) {
        throw new ConflictException(
          'Ce profil a changé entre-temps : actualisez la page.',
        );
      }
      // La chaîne recopie le statut du profil (contenus visibles ou masqués)
      await this.channels.syncChannel(tx, id);
      // L'identité envoyée est validée avec le profil
      if (verify && p.kyc && p.kyc.status === VerificationStatus.PENDING) {
        await tx.servantKyc.update({
          where: { id: p.kyc.id },
          data: {
            status: VerificationStatus.VERIFIED,
            note: null,
            reviewedAt: now,
            reviewedById: actorId,
          },
        });
      }
    });
    await this.audit.log({
      actorId,
      action: 'servant.status',
      entityType: 'servant_profile',
      entityId: id,
      data: {
        from: p.status,
        status: dto.status,
        note: dto.note ?? null,
        typeId: dto.typeId ?? null,
      },
    });
    void this.notifyDecision(p.userId, dto.status);
    return this.findOne(actorId, id);
  }

  /** Refuser l'identité seule (pièce illisible, selfie flou…) : le serviteur la renvoie. */
  async rejectKyc(actorId: string, id: string, note: string) {
    const k = await this.prisma.servantKyc.findUnique({
      where: { servantId: id },
      select: { id: true, status: true, servant: { select: { userId: true } } },
    });
    if (!k) throw new NotFoundException('Aucune identité envoyée.');
    if (k.status !== VerificationStatus.PENDING) {
      throw new ConflictException('Cette identité n’est plus en attente.');
    }
    await this.prisma.servantKyc.update({
      where: { id: k.id },
      data: {
        status: VerificationStatus.REJECTED,
        note,
        reviewedAt: new Date(),
        reviewedById: actorId,
      },
    });
    await this.audit.log({
      actorId,
      action: 'servant_kyc.rejected',
      entityType: 'servant_kyc',
      entityId: k.id,
      data: { note },
    });
    void this.push
      .notifyUsers([k.servant.userId], {
        title: 'Identité à renvoyer',
        body: 'Votre pièce ou votre selfie n’a pas pu être vérifié. Le motif est indiqué dans votre espace serviteur.',
        titleEn: 'Please resend your ID',
        bodyEn:
          'Your ID or selfie could not be verified. The reason is shown in your servant space.',
        route: 'eclesify://app/servant',
        dataType: 'servant',
      })
      .catch(() => undefined);
    return this.findOne(actorId, id);
  }

  /** Prédicateurs et responsables d'église dont le nom ressemble à celui du demandeur. */
  private async similarPreachers(
    userId: string,
    names: (string | null | undefined)[],
  ) {
    const words = nameWords(...names);
    if (!words.length) return [];
    const users = await this.prisma.user.findMany({
      where: {
        id: { not: userId },
        branchRoles: { some: { role: { in: PREACHING_ROLES } } },
        OR: words.flatMap((w) => [
          { firstName: { contains: w, mode: 'insensitive' as const } },
          { lastName: { contains: w, mode: 'insensitive' as const } },
        ]),
      },
      take: 50,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        phone: true,
        branchRoles: {
          where: { role: { in: PREACHING_ROLES } },
          select: {
            role: true,
            branch: {
              select: { organization: { select: { id: true, name: true } } },
            },
          },
        },
      },
    });
    return users
      .filter((u) =>
        looksLikeSameName(words, nameWords(u.firstName, u.lastName)),
      )
      .slice(0, 5)
      .map((u) => ({
        id: u.id,
        name: [u.firstName, u.lastName].filter(Boolean).join(' '),
        phone: u.phone,
        churches: [
          ...new Map(
            u.branchRoles.map((r) => [
              r.branch.organization.id,
              r.branch.organization,
            ]),
          ).values(),
        ],
      }));
  }

  private notifyDecision(userId: string, status: VerificationStatus) {
    const texts: Partial<
      Record<VerificationStatus, [string, string, string, string]>
    > = {
      VERIFIED: [
        'Profil de serviteur validé',
        'Votre page est en ligne : retrouvez « Mon espace » dans le menu.',
        'Servant profile approved',
        'Your page is live: find “My space” in the menu.',
      ],
      REJECTED: [
        'Demande de serviteur non retenue',
        'Le motif est indiqué dans votre espace serviteur.',
        'Servant request not approved',
        'The reason is shown in your servant space.',
      ],
      SUSPENDED: [
        'Profil de serviteur suspendu',
        'Le motif est indiqué dans votre espace serviteur.',
        'Servant profile suspended',
        'The reason is shown in your servant space.',
      ],
    };
    const t = texts[status];
    if (!t) return Promise.resolve();
    return this.push
      .notifyUsers([userId], {
        title: t[0],
        body: t[1],
        titleEn: t[2],
        bodyEn: t[3],
        route: 'eclesify://app/servant',
        dataType: 'servant',
      })
      .catch(() => undefined);
  }
}

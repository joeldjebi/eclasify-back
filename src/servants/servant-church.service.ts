import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import {
  OrganizationKind,
  ServantSuspensionReason,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotifyService } from '../push/push-notify.service';
import { ServantChannelService } from './servant-channel.service';
import { CHURCH_STATUSES_THAT_COUNT, PREACHING_ROLES } from './servant-rules';

export type PreachingChurch = { id: string; name: string };

/** Motif enregistré sur un profil écarté automatiquement (montré au serviteur et au Super Admin). */
export function churchRoleNote(churchName: string) {
  return `Vous prêchez dans l’église ${churchName} : votre ministère passe par cette église.`;
}

/**
 * Règle « un serviteur n'a pas d'église » : contrôle à la demande, et application automatique
 * quand une personne reçoit un rôle de prédication dans une église (inscription d'un ministère,
 * ajout d'un membre, église remise en état par le Super Admin).
 */
@Injectable()
export class ServantChurchService {
  private readonly logger = new Logger(ServantChurchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly push: PushNotifyService,
    private readonly channels: ServantChannelService,
  ) {}

  /** Première église où la personne dirige ou prêche (null s'il n'y en a pas). */
  async preachingChurch(userId: string): Promise<PreachingChurch | null> {
    const role = await this.prisma.branchRole.findFirst({
      where: {
        userId,
        role: { in: PREACHING_ROLES },
        branch: {
          organization: {
            // Une chaîne de serviteur n'est pas une église (défense en profondeur : il n'y a pas de rôle)
            kind: OrganizationKind.CHURCH,
            verificationStatus: { in: CHURCH_STATUSES_THAT_COUNT },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        branch: {
          select: { organization: { select: { id: true, name: true } } },
        },
      },
    });
    return role?.branch.organization ?? null;
  }

  /**
   * À appeler après qu'une personne a reçu un rôle de prédication. Sans effet si elle n'a pas de
   * profil de serviteur ou si le rôle ne compte pas. Ne lève jamais : l'action d'origine (ajout d'un
   * membre, inscription) ne doit pas échouer à cause de cette règle.
   */
  async enforceFor(userIds: string[]): Promise<void> {
    for (const userId of new Set(userIds)) {
      try {
        await this.enforceOne(userId);
      } catch (error) {
        this.logger.error(
          `Règle serviteur non appliquée pour ${userId} : ${String(error)}`,
        );
      }
    }
  }

  /** Tous les responsables et prédicateurs d'une église (après un changement de statut). */
  async enforceForOrganization(organizationId: string): Promise<void> {
    const roles = await this.prisma.branchRole.findMany({
      where: {
        role: { in: PREACHING_ROLES },
        branch: {
          organizationId,
          organization: { kind: OrganizationKind.CHURCH },
        },
        user: { servantProfile: { isNot: null } },
      },
      select: { userId: true },
    });
    await this.enforceFor(roles.map((r) => r.userId));
  }

  private async enforceOne(userId: string) {
    const profile = await this.prisma.servantProfile.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (!profile) return;
    if (
      profile.status !== VerificationStatus.PENDING &&
      profile.status !== VerificationStatus.VERIFIED
    ) {
      return;
    }
    const church = await this.preachingChurch(userId);
    if (!church) return;
    const now = new Date();
    const note = churchRoleNote(church.name);
    // En attente : demande refusée ; validé : profil suspendu (repris par le ministère plus tard)
    const pending = profile.status === VerificationStatus.PENDING;
    const moved = await this.prisma.servantProfile.updateMany({
      where: { id: profile.id, status: profile.status },
      data: pending
        ? {
            status: VerificationStatus.REJECTED,
            verificationNote: note,
            churchOrganizationId: church.id,
          }
        : {
            status: VerificationStatus.SUSPENDED,
            verificationNote: note,
            suspendedAt: now,
            suspensionReason: ServantSuspensionReason.CHURCH_ROLE,
            churchOrganizationId: church.id,
            reactivationRequestedAt: null,
          },
    });
    if (moved.count === 0) return;
    // La chaîne suit : contenus masqués tant que le profil n'est pas validé
    await this.channels.syncChannel(this.prisma, profile.id);
    await this.audit.log({
      actorId: undefined,
      action: pending ? 'servant.auto_reject' : 'servant.auto_suspend',
      entityType: 'servant_profile',
      entityId: profile.id,
      data: { organizationId: church.id, reason: 'CHURCH_ROLE' },
    });
    void this.push
      .notifyUsers([userId], {
        title: pending
          ? 'Demande de serviteur close'
          : 'Profil de serviteur suspendu',
        body: `Vous prêchez maintenant dans l’église ${church.name} : votre ministère passe par cette église.`,
        titleEn: pending
          ? 'Servant request closed'
          : 'Servant profile suspended',
        bodyEn: `You now preach in ${church.name}: your ministry goes through this church.`,
        route: 'eclesify://app/servant',
        dataType: 'servant',
      })
      .catch(() => undefined);
  }
}

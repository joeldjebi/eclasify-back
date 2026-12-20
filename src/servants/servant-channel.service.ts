import { Injectable } from '@nestjs/common';
import {
  OrganizationKind,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { channelStatusFor } from './servant-rules';

type Db = PrismaService | Prisma.TransactionClient;

export type ServantChannel = { organizationId: string; branchId: string };

/**
 * Chaîne d'un serviteur de Dieu : une organisation de nature SERVANT_CHANNEL, créée au premier
 * envoi, qui porte ses médias, séries et enseignements. Le serviteur n'y a AUCUN rôle (BranchRole) :
 * tout passe par les routes dédiées /me/servant/… qui contrôlent la propriété via
 * ServantProfile.channelOrganizationId. Son statut de vérification recopie celui du profil.
 */
@Injectable()
export class ServantChannelService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Chaîne du serviteur, créée au premier appel (transaction + verrou sur le profil : deux envois
   * simultanés ne créent qu'une chaîne). Le profil doit être validé.
   */
  async ensureChannel(profileId: string): Promise<ServantChannel> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM servant_profiles WHERE id = ${profileId}::uuid FOR UPDATE`;
      const profile = await tx.servantProfile.findUniqueOrThrow({
        where: { id: profileId },
        select: {
          id: true,
          userId: true,
          displayName: true,
          countryId: true,
          status: true,
          channelOrganizationId: true,
        },
      });
      if (profile.channelOrganizationId) {
        const main = await this.mainBranch(tx, profile.channelOrganizationId);
        return {
          organizationId: profile.channelOrganizationId,
          branchId: main,
        };
      }
      const org = await tx.organization.create({
        data: {
          kind: OrganizationKind.SERVANT_CHANNEL,
          name: profile.displayName,
          slug: `servant-${profile.id}`,
          countryId: profile.countryId,
          createdById: profile.userId,
          verificationStatus: channelStatusFor(profile.status),
          verifiedAt:
            profile.status === VerificationStatus.VERIFIED ? new Date() : null,
          subtitlesAutoPublish: true,
        },
        select: { id: true },
      });
      const branch = await tx.branch.create({
        data: { organizationId: org.id, name: profile.displayName },
        select: { id: true },
      });
      await tx.servantProfile.update({
        where: { id: profile.id },
        data: { channelOrganizationId: org.id },
      });
      return { organizationId: org.id, branchId: branch.id };
    });
  }

  /**
   * Recopie sur la chaîne (si elle existe) le statut, le nom et le pays du profil. À appeler à
   * chaque changement de statut du profil, dans la même transaction quand c'est possible.
   */
  async syncChannel(db: Db, profileId: string): Promise<void> {
    const profile = await db.servantProfile.findUnique({
      where: { id: profileId },
      select: {
        status: true,
        displayName: true,
        countryId: true,
        channelOrganizationId: true,
      },
    });
    if (!profile?.channelOrganizationId) return;
    const status = channelStatusFor(profile.status);
    const org = await db.organization.findUnique({
      where: { id: profile.channelOrganizationId },
      select: { verificationStatus: true, name: true, countryId: true },
    });
    if (!org) return;
    if (
      org.verificationStatus === status &&
      org.name === profile.displayName &&
      org.countryId === profile.countryId
    ) {
      return;
    }
    await db.organization.update({
      where: { id: profile.channelOrganizationId },
      data: {
        verificationStatus: status,
        verifiedAt:
          status === VerificationStatus.VERIFIED &&
          org.verificationStatus !== status
            ? new Date()
            : undefined,
        name: profile.displayName,
        countryId: profile.countryId,
      },
    });
  }

  /** Branche principale (la seule) de la chaîne. */
  private async mainBranch(db: Db, organizationId: string): Promise<string> {
    const branch = await db.branch.findFirstOrThrow({
      where: { organizationId, parentId: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return branch.id;
  }
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import { slugify } from '../common/utils/slugify';
import {
  BranchRoleType,
  MediaKind,
  MediaStatus,
  Prisma,
} from '../generated/prisma/client';
import { MEDIA_RULES } from '../media/media-rules';
import { PrismaService } from '../prisma/prisma.service';
import { ServantChurchService } from '../servants/servant-church.service';
import { ExternalImageService } from '../common/external-image/external-image.service';
import { StorageService } from '../storage/storage.service';
import { currentLanguage } from '../common/i18n/request-language';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateServiceFeeSettingsDto } from './dto/service-fee-settings.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import {
  organizationDisplaySelect,
  presentOrganizationLogo,
} from './organization-logo';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly externalImages: ExternalImageService,
    private readonly servants: ServantChurchService,
  ) {}

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugify(name) || 'eglise';
    let slug = base;
    while (await this.prisma.organization.findUnique({ where: { slug } })) {
      slug = `${base}-${randomBytes(2).toString('hex')}`;
    }
    return slug;
  }

  /**
   * Inscription d'un ministère : crée l'organisation, son église mère,
   * et donne au créateur le rôle ORG_ADMIN. Statut : en attente de vérification.
   */
  async create(userId: string, dto: CreateOrganizationDto) {
    const country = await this.prisma.country.findUnique({
      where: { iso2: dto.country.toUpperCase() },
    });
    if (!country?.isActive) {
      throw new BadRequestException("Ce pays n'est pas disponible.");
    }
    const slug = await this.uniqueSlug(dto.name);

    const organization = await this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: {
          countryId: country.id,
          name: dto.name,
          slug,
          description: dto.description,
          createdById: userId,
        },
      });
      const main = await tx.branch.create({
        data: {
          organizationId: org.id,
          // Nom par défaut dans la langue de l'église qui s'inscrit
          name:
            dto.mainBranchName ??
            (currentLanguage() === 'en' ? 'Main church' : 'Église mère'),
          city: dto.city,
          address: dto.address,
        },
      });
      await tx.branchRole.create({
        data: { userId, branchId: main.id, role: BranchRoleType.ORG_ADMIN },
      });
      return org;
    });

    await this.audit.log({
      actorId: userId,
      action: 'organization.create',
      entityType: 'organization',
      entityId: organization.id,
      data: { name: dto.name, country: country.iso2 },
    });
    // Un serviteur solo qui inscrit son ministère : son profil solo s'arrête (transfert prévu)
    await this.servants.enforceFor([userId]);
    return this.findOne(userId, organization.id);
  }

  /** Organisations où l'utilisateur a au moins un rôle, avec ses rôles. */
  async listMine(userId: string) {
    const roles = await this.prisma.branchRole.findMany({
      where: { userId },
      select: {
        role: true,
        branch: {
          select: {
            id: true,
            name: true,
            parentId: true,
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
                ...organizationDisplaySelect,
                verificationStatus: true,
                country: { select: { iso2: true, name: true } },
              },
            },
          },
        },
      },
    });

    const byOrg = new Map<
      string,
      (typeof roles)[number]['branch']['organization'] & {
        roles: { role: BranchRoleType; branchId: string; branchName: string }[];
      }
    >();
    for (const { role, branch } of roles) {
      const org = byOrg.get(branch.organization.id) ?? {
        ...branch.organization,
        roles: [],
      };
      org.roles.push({ role, branchId: branch.id, branchName: branch.name });
      byOrg.set(org.id, org);
    }
    return Promise.all(
      [...byOrg.values()].map((org) =>
        presentOrganizationLogo(this.storage, org),
      ),
    );
  }

  async findOne(userId: string, organizationId: string) {
    const accessible = await this.access.accessibleBranchIds(
      userId,
      organizationId,
    );
    if (accessible.length === 0) {
      // L'équipe de prière ouvre l'espace de l'église (nom, logo) mais rien d'autre
      const prayerTeam = await this.prisma.branchRole.count({
        where: {
          userId,
          role: BranchRoleType.PRAYER_TEAM,
          branch: { organizationId },
        },
      });
      if (prayerTeam === 0) {
        throw new ForbiddenException(
          "Vous n'avez pas accès à cette organisation.",
        );
      }
    }
    const org = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      include: {
        country: {
          select: {
            iso2: true,
            name: true,
            currencyCode: true,
            timezone: true,
          },
        },
        _count: { select: { branches: true } },
        logo: { select: { originalPath: true } },
      },
    });
    const main = await this.access.mainBranch(organizationId);
    const myRoles = await this.access.rolesOnBranch(userId, main.id);
    return {
      ...(await presentOrganizationLogo(this.storage, org)),
      mainBranchId: main.id,
      isOrgAdmin: myRoles.includes('ORG_ADMIN'),
    };
  }

  async update(
    userId: string,
    organizationId: string,
    dto: UpdateOrganizationDto,
  ) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const { logoMediaId, logoUrl, ...fields } = dto;
    const data: Prisma.OrganizationUncheckedUpdateInput = { ...fields };
    const link = typeof logoUrl === 'string' ? logoUrl.trim() || null : logoUrl;
    if (logoMediaId && link) {
      throw new BadRequestException(
        'Choisissez soit une image envoyée, soit un lien pour le logo, pas les deux.',
      );
    }
    if (logoMediaId !== undefined) {
      if (logoMediaId !== null) {
        await this.assertUsableLogo(organizationId, logoMediaId);
      }
      data.logoMediaId = logoMediaId;
      data.logoUrl = null; // un média choisi remplace le lien (et « retirer » efface les deux)
    }
    if (link) {
      data.logoUrl = await this.externalImages.assertUsable(link);
      data.logoMediaId = null; // un lien choisi remplace le média
    } else if (link === null) {
      data.logoUrl = null;
    }
    await this.prisma.organization.update({
      where: { id: organizationId },
      data,
    });
    await this.audit.log({
      actorId: userId,
      action: 'organization.update',
      entityType: 'organization',
      entityId: organizationId,
      data: { ...dto },
    });
    return this.findOne(userId, organizationId);
  }

  /**
   * Frais de service : qui les paie (semences, boutique, billets) et taux du pays.
   * Réservé à l'administrateur du ministère.
   */
  async getServiceFeeSettings(userId: string, organizationId: string) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        seedFeeBearer: true,
        shopFeeBearer: true,
        ticketFeeBearer: true,
        country: {
          select: {
            seedServiceFeeRate: true,
            shopServiceFeeRate: true,
            ticketServiceFeeRate: true,
            providerFeesPaidBy: true,
            currencyCode: true,
            currencySymbol: true,
            currencyDecimals: true,
          },
        },
      },
    });
    if (!org) throw new NotFoundException('Cette église est introuvable.');
    return {
      seedFeeBearer: org.seedFeeBearer,
      shopFeeBearer: org.shopFeeBearer,
      ticketFeeBearer: org.ticketFeeBearer,
      providerFeesPaidBy: org.country.providerFeesPaidBy,
      rates: {
        seed: Number(org.country.seedServiceFeeRate),
        shop: Number(org.country.shopServiceFeeRate),
        ticket: Number(org.country.ticketServiceFeeRate),
      },
      currencyCode: org.country.currencyCode,
      currencySymbol: org.country.currencySymbol,
      currencyDecimals: org.country.currencyDecimals,
    };
  }

  async updateServiceFeeSettings(
    userId: string,
    organizationId: string,
    dto: UpdateServiceFeeSettingsDto,
  ) {
    await this.access.assertOrgRole(userId, organizationId, [
      BranchRoleType.ORG_ADMIN,
    ]);
    const data = {
      ...(dto.seedFeeBearer ? { seedFeeBearer: dto.seedFeeBearer } : {}),
      ...(dto.shopFeeBearer ? { shopFeeBearer: dto.shopFeeBearer } : {}),
      ...(dto.ticketFeeBearer ? { ticketFeeBearer: dto.ticketFeeBearer } : {}),
    };
    if (Object.keys(data).length > 0) {
      await this.prisma.organization.update({
        where: { id: organizationId },
        data,
      });
      await this.audit.log({
        actorId: userId,
        action: 'organization.service_fees.update',
        entityType: 'organization',
        entityId: organizationId,
        data,
      });
    }
    return this.getServiceFeeSettings(userId, organizationId);
  }

  /** Le logo doit être une image prête (JPEG, PNG ou WebP) envoyée par ce ministère. */
  private async assertUsableLogo(organizationId: string, mediaId: string) {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        organizationId: true,
        kind: true,
        status: true,
        mimeType: true,
      },
    });
    if (
      !media ||
      media.organizationId !== organizationId ||
      media.kind !== MediaKind.IMAGE ||
      media.status !== MediaStatus.READY ||
      !MEDIA_RULES.IMAGE.mimeTypes.includes(media.mimeType)
    ) {
      throw new BadRequestException(
        'Logo invalide : choisissez une image JPEG, PNG ou WebP envoyée par ce ministère.',
      );
    }
  }
}

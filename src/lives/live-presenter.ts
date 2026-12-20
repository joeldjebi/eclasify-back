import {
  LiveReviewStatus,
  LiveStatus,
  OrganizationKind,
  Prisma,
  VerificationStatus,
} from '../generated/prisma/client';
import { organizationDisplaySelect } from '../organizations/organization-logo';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { embedUrlFor } from './live-links';

/** Après 6 h sans « Terminer », un live est considéré comme terminé. */
export const LIVE_MAX_DURATION_MS = 6 * 60 * 60 * 1000;

export const liveSelect = {
  id: true,
  organizationId: true,
  branchId: true,
  platform: true,
  url: true,
  videoId: true,
  title: true,
  description: true,
  status: true,
  scheduledAt: true,
  startedAt: true,
  endedAt: true,
  createdAt: true,
  updatedAt: true,
  hiddenByAdmin: true,
  adminHiddenReason: true,
  adminHiddenAt: true,
  reviewStatus: true,
  reviewReason: true,
  reviewedAt: true,
  organization: {
    select: {
      id: true,
      name: true,
      slug: true,
      verificationStatus: true,
      liveTrusted: true,
      ...organizationDisplaySelect,
    },
  },
  branch: { select: { id: true, name: true, isActive: true } },
} satisfies Prisma.LiveStreamSelect;

export type LiveRow = Prisma.LiveStreamGetPayload<{
  select: typeof liveSelect;
}>;

/**
 * Un live est visible des fidèles : validé par Eclesify (ou église autorisée), ministère vérifié,
 * non masqué, branche active (ou tout le ministère).
 */
export const visibleLive = (): Prisma.LiveStreamWhereInput => ({
  reviewStatus: LiveReviewStatus.APPROVED,
  hiddenByAdmin: false,
  organization: {
    verificationStatus: VerificationStatus.VERIFIED,
    kind: OrganizationKind.CHURCH,
  },
  OR: [{ branchId: null }, { branch: { isActive: true } }],
});

export function isPubliclyVisible(row: LiveRow): boolean {
  return (
    row.reviewStatus === LiveReviewStatus.APPROVED &&
    !row.hiddenByAdmin &&
    row.organization.verificationStatus === VerificationStatus.VERIFIED &&
    (!row.branch || row.branch.isActive)
  );
}

/** Forme publique (LivePublic), commune au site, à l'app et au temps réel. */
export async function presentLive(storage: StorageService, row: LiveRow) {
  const { logo, ...org } = row.organization;
  const logoUrl = logo
    ? await storage.signedUrl(logo.originalPath)
    : org.logoUrl;
  return {
    id: row.id,
    platform: row.platform,
    url: row.url,
    embedUrl: embedUrlFor(row),
    title: row.title,
    description: row.description,
    status: row.status,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    createdAt: row.createdAt,
    org: {
      id: org.id,
      name: org.name,
      sigle: org.acronym,
      acronym: org.acronym,
      slug: org.slug,
      logoUrl,
    },
    branch: row.branch ? { id: row.branch.id, name: row.branch.name } : null,
  };
}

export type LivePublic = Awaited<ReturnType<typeof presentLive>>;

/** Forme du back-office et de la console : publique + champs de gestion. */
export async function presentManagedLive(
  storage: StorageService,
  row: LiveRow,
) {
  return {
    ...(await presentLive(storage, row)),
    organizationId: row.organizationId,
    branchId: row.branchId,
    updatedAt: row.updatedAt,
    hiddenByAdmin: row.hiddenByAdmin,
    adminHiddenReason: row.adminHiddenReason,
    adminHiddenAt: row.adminHiddenAt,
    /** Validation Eclesify : PENDING (en attente), APPROVED, REJECTED (motif dans reviewReason) */
    reviewStatus: row.reviewStatus,
    reviewReason: row.reviewReason,
    reviewedAt: row.reviewedAt,
  };
}

/** Ministères (parmi ceux donnés) qui ont un live en cours visible. */
export async function liveOrganizationIds(
  prisma: PrismaService,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.liveStream.findMany({
    where: {
      ...visibleLive(),
      organizationId: { in: ids },
      status: LiveStatus.LIVE,
    },
    select: { organizationId: true },
    distinct: ['organizationId'],
  });
  return new Set(rows.map((r) => r.organizationId));
}

import { Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';

/**
 * Champs d'affichage d'une organisation, en plus de son nom : sigle, et de quoi
 * présenter le logo (chemin de l'image pour un lien signé, ancien lien externe en secours).
 */
export const organizationDisplaySelect = {
  acronym: true,
  logoUrl: true,
  logo: { select: { originalPath: true } },
} satisfies Prisma.OrganizationSelect;

type WithLogo = {
  logoUrl: string | null;
  logo: { originalPath: string } | null;
};

/**
 * Remplace le chemin de stockage du logo par un lien de lecture temporaire,
 * exposé sous le champ historique `logoUrl` (les clients n'ont rien à changer).
 */
export async function presentOrganizationLogo<T extends WithLogo>(
  storage: StorageService,
  org: T,
): Promise<Omit<T, 'logo'>> {
  const { logo, ...rest } = org;
  return {
    ...rest,
    logoUrl: logo ? await storage.signedUrl(logo.originalPath) : rest.logoUrl,
  };
}

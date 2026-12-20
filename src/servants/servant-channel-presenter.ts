import { AppLanguage } from '../common/i18n/language';
import { OrganizationKind, Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import { profilePhotoSelect, profilePhotoUrl } from '../users/user-avatar';
import { presentType, servantTypeSelect } from './servant-types.service';

/** Serviteur propriétaire d'une chaîne : de quoi le présenter (nom, type, selfie du compte). */
export const servantChannelSelect = {
  id: true,
  slug: true,
  displayName: true,
  type: { select: servantTypeSelect },
  ...profilePhotoSelect,
} satisfies Prisma.ServantProfileSelect;

/** À ajouter au `select` d'une organisation pour pouvoir présenter le serviteur d'une chaîne. */
export const organizationServantSelect = {
  kind: true,
  servantChannel: { select: servantChannelSelect },
} satisfies Prisma.OrganizationSelect;

type ServantRow = Prisma.ServantProfileGetPayload<{
  select: typeof servantChannelSelect;
}>;

type WithServant = {
  kind: OrganizationKind;
  servantChannel: ServantRow | null;
};

/**
 * Le serviteur derrière une chaîne, tel que vu par les fidèles (champ `servant` des enseignements,
 * séries et partages) ; null pour une église. Une chaîne n'est visible que si son serviteur est
 * validé (son statut est recopié sur la chaîne) : `verified` vaut donc toujours true.
 */
export async function presentServant(
  storage: StorageService,
  org: WithServant,
  lang: AppLanguage,
) {
  if (org.kind !== OrganizationKind.SERVANT_CHANNEL || !org.servantChannel) {
    return null;
  }
  const s = org.servantChannel;
  return {
    id: s.id,
    slug: s.slug,
    displayName: s.displayName,
    photoUrl: await profilePhotoUrl(storage, s),
    type: presentType(s.type, lang),
    verified: true as const,
  };
}

export type PresentedServant = NonNullable<
  Awaited<ReturnType<typeof presentServant>>
>;

/**
 * Pour les versions de l'app qui ne connaissent pas `servant` : la chaîne se présente sous le nom
 * et la photo du serviteur (nom, sigle vide, logo = selfie du compte).
 */
export function asServantOrganization<
  T extends {
    name: string;
    acronym: string | null;
    logoUrl: string | null;
  },
>(org: T, servant: PresentedServant | null): T {
  if (!servant) return org;
  return {
    ...org,
    name: servant.displayName,
    acronym: null,
    logoUrl: servant.photoUrl,
  };
}

/** Prédicateur d'un contenu de chaîne : nom, type (« Prophète ») et photo du serviteur. */
export function asServantPreacher<
  T extends { name: string; title: string | null; avatarUrl: string | null },
>(preacher: T, servant: PresentedServant | null): T {
  if (!servant) return preacher;
  return {
    ...preacher,
    name: servant.displayName,
    title: servant.type.name,
    avatarUrl: servant.photoUrl,
  };
}

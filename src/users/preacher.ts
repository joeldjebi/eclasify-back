import { Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from './user-avatar';

/** Champs publics d'un prédicateur (cartes d'enseignement, pages Pasteur). */
export const preacherSelect = {
  id: true,
  firstName: true,
  lastName: true,
  preacherTitle: true,
  ...userAvatarSelect,
} satisfies Prisma.UserSelect;

type PreacherRow = Prisma.UserGetPayload<{ select: typeof preacherSelect }>;

/** Nom affiché : « Prénom Nom », ou « Prédicateur » si le profil est vide. */
export function displayName(u: {
  firstName: string | null;
  lastName: string | null;
}): string {
  return (
    [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || 'Prédicateur'
  );
}

/**
 * Présentation publique : id, prénom, nom, `name` (nom affiché), `title` (ex : « Pasteur principal »)
 * et `avatarUrl` (lien temporaire de la photo de profil, ou null).
 */
export async function presentPreacher(storage: StorageService, p: PreacherRow) {
  const { preacherTitle, ...rest } = await presentUserAvatar(storage, p);
  return {
    id: rest.id,
    firstName: rest.firstName,
    lastName: rest.lastName,
    name: displayName(rest),
    title: preacherTitle,
    avatarUrl: rest.avatarUrl,
  };
}

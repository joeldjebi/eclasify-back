import { Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';

/**
 * De quoi présenter la photo de profil d'un utilisateur : chemin de l'image
 * (pour un lien signé calculé à la lecture) et ancien lien externe en secours.
 */
export const userAvatarSelect = {
  avatarUrl: true,
  avatar: { select: { originalPath: true } },
} satisfies Prisma.UserSelect;

type WithAvatar = {
  avatarUrl: string | null;
  avatar: { originalPath: string } | null;
};

/**
 * Remplace le chemin de stockage de la photo par un lien de lecture temporaire,
 * exposé sous `avatarUrl` (jamais stocké : les liens S3 expirent).
 */
export async function presentUserAvatar<T extends WithAvatar>(
  storage: StorageService,
  user: T,
): Promise<Omit<T, 'avatar'>> {
  const { avatar, ...rest } = user;
  return {
    ...rest,
    avatarUrl: avatar
      ? await storage.signedUrl(avatar.originalPath)
      : rest.avatarUrl,
  };
}

/**
 * Photo publique d'un profil d'intercesseur ou de serviteur : c'est le selfie du compte
 * (décision du 2026-12-20 : un seul selfie par personne, pris dans l'app). L'ancienne colonne
 * `photo_url` des profils (lien collé à la main) n'est plus lue ni écrite.
 */
export const profilePhotoSelect = {
  user: { select: { avatar: { select: { originalPath: true } } } },
} as const;

export type WithProfilePhoto = {
  user: { avatar: { originalPath: string } | null } | null;
};

/** Lien de lecture temporaire du selfie du compte ; null sans photo. */
export async function profilePhotoUrl(
  storage: StorageService,
  p: WithProfilePhoto,
): Promise<string | null> {
  const path = p.user?.avatar?.originalPath;
  return path ? storage.signedUrl(path) : null;
}

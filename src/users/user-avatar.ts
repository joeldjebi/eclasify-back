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

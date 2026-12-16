import { SetMetadata } from '@nestjs/common';

export const ALLOW_UNVERIFIED_KEY = 'allowUnverifiedEmail';

/**
 * Route ouverte aux comptes du back-office dont l'adresse e-mail n'est pas encore vérifiée
 * (routes /auth/* utiles : profil, renvoi du lien, changement d'adresse, déconnexion…).
 * Toutes les autres routes leur répondent 403 `EMAIL_NOT_VERIFIED`.
 */
export const AllowUnverified = () => SetMetadata(ALLOW_UNVERIFIED_KEY, true);

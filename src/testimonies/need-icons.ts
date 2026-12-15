/**
 * Icônes autorisées pour les besoins « Pour ce que vous vivez » (`LifeNeed.iconKey`).
 *
 * Chaque clé doit être connue des deux clients, sinon la pastille montre une icône par défaut :
 * - app : `needIcon` dans eclasify-mobile/lib/features/impact/impact_widgets.dart ;
 * - site : `NEED_ICONS` dans eclasify-web/src/lib/impact.ts.
 * N'ajoutez pas de clé ici sans l'ajouter aussi dans ces deux fichiers (et dans
 * eclasify-front/src/pages/admin/needIcons.ts pour la grille de la console).
 */
export const NEED_ICON_KEYS = [
  'grief',
  'anxiety',
  'family',
  'finance',
  'healing',
  'doubt',
  'forgiveness',
  'new-believer',
  'youth',
  'home',
  'sun',
  'book',
] as const;

export type NeedIconKey = (typeof NEED_ICON_KEYS)[number];

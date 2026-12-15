/**
 * Thèmes de besoin proposés au lancement (découverte « par besoin », comme Pray.com ou Abide).
 * `nameEn` : nom anglais (V1 bilingue, voir la migration 20261216100000_i18n_v1).
 * `iconKey` est un nom d'icône neutre : chaque application l'associe à sa propre icône.
 * Insérés par prisma/seed.ts sans écraser les modifications du Super Admin.
 */
export const DEFAULT_THEMES = [
  { slug: 'foi', name: 'Foi', nameEn: 'Faith', iconKey: 'faith' },
  { slug: 'priere', name: 'Prière', nameEn: 'Prayer', iconKey: 'prayer' },
  {
    slug: 'famille-couple',
    name: 'Famille & couple',
    nameEn: 'Family & Marriage',
    iconKey: 'family',
  },
  {
    slug: 'guerison-delivrance',
    name: 'Guérison & délivrance',
    nameEn: 'Healing & Deliverance',
    iconKey: 'healing',
  },
  {
    slug: 'finances-travail',
    name: 'Finances & travail',
    nameEn: 'Finances & Work',
    iconKey: 'finance',
  },
  { slug: 'jeunesse', name: 'Jeunesse', nameEn: 'Youth', iconKey: 'youth' },
  {
    slug: 'louange-adoration',
    name: 'Louange & adoration',
    nameEn: 'Praise & Worship',
    iconKey: 'worship',
  },
  {
    slug: 'evangelisation',
    name: 'Évangélisation',
    nameEn: 'Evangelism',
    iconKey: 'evangelism',
  },
  {
    slug: 'saint-esprit',
    name: 'Saint-Esprit',
    nameEn: 'Holy Spirit',
    iconKey: 'holy-spirit',
  },
  {
    slug: 'esperance-consolation',
    name: 'Espérance & consolation',
    nameEn: 'Hope & Comfort',
    iconKey: 'hope',
  },
  { slug: 'sagesse', name: 'Sagesse', nameEn: 'Wisdom', iconKey: 'wisdom' },
  {
    slug: 'vie-chretienne',
    name: 'Vie chrétienne',
    nameEn: 'Christian Living',
    iconKey: 'christian-life',
  },
  // « Pour ce que vous vivez » (voir la migration 20261215140000_testimonies)
  {
    slug: 'deuil',
    name: 'Deuil & perte',
    nameEn: 'Grief & Loss',
    iconKey: 'grief',
  },
  {
    slug: 'anxiete-peur',
    name: 'Anxiété & peur',
    nameEn: 'Anxiety & Fear',
    iconKey: 'anxiety',
  },
  {
    slug: 'doute-questions',
    name: 'Doute & questions',
    nameEn: 'Doubt & Questions',
    iconKey: 'doubt',
  },
  {
    slug: 'pardon',
    name: 'Pardon',
    nameEn: 'Forgiveness',
    iconKey: 'forgiveness',
  },
  {
    slug: 'nouveau-croyant',
    name: 'Nouveau croyant',
    nameEn: 'New Believer',
    iconKey: 'new-believer',
  },
].map((theme, index) => ({ ...theme, sortOrder: (index + 1) * 10 }));

/** Nombre maximal de thèmes par enseignement. */
export const MAX_THEMES_PER_TEACHING = 3;

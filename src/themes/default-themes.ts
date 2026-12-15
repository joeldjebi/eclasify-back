/**
 * Thèmes de besoin proposés au lancement (découverte « par besoin », comme Pray.com ou Abide).
 * `iconKey` est un nom d'icône neutre : chaque application l'associe à sa propre icône.
 * Insérés par prisma/seed.ts sans écraser les modifications du Super Admin.
 */
export const DEFAULT_THEMES = [
  { slug: 'foi', name: 'Foi', iconKey: 'faith' },
  { slug: 'priere', name: 'Prière', iconKey: 'prayer' },
  { slug: 'famille-couple', name: 'Famille & couple', iconKey: 'family' },
  {
    slug: 'guerison-delivrance',
    name: 'Guérison & délivrance',
    iconKey: 'healing',
  },
  { slug: 'finances-travail', name: 'Finances & travail', iconKey: 'finance' },
  { slug: 'jeunesse', name: 'Jeunesse', iconKey: 'youth' },
  {
    slug: 'louange-adoration',
    name: 'Louange & adoration',
    iconKey: 'worship',
  },
  { slug: 'evangelisation', name: 'Évangélisation', iconKey: 'evangelism' },
  { slug: 'saint-esprit', name: 'Saint-Esprit', iconKey: 'holy-spirit' },
  {
    slug: 'esperance-consolation',
    name: 'Espérance & consolation',
    iconKey: 'hope',
  },
  { slug: 'sagesse', name: 'Sagesse', iconKey: 'wisdom' },
  { slug: 'vie-chretienne', name: 'Vie chrétienne', iconKey: 'christian-life' },
  // « Pour ce que vous vivez » (voir la migration 20261215140000_testimonies)
  { slug: 'deuil', name: 'Deuil & perte', iconKey: 'grief' },
  { slug: 'anxiete-peur', name: 'Anxiété & peur', iconKey: 'anxiety' },
  { slug: 'doute-questions', name: 'Doute & questions', iconKey: 'doubt' },
  { slug: 'pardon', name: 'Pardon', iconKey: 'forgiveness' },
  { slug: 'nouveau-croyant', name: 'Nouveau croyant', iconKey: 'new-believer' },
].map((theme, index) => ({ ...theme, sortOrder: (index + 1) * 10 }));

/** Nombre maximal de thèmes par enseignement. */
export const MAX_THEMES_PER_TEACHING = 3;

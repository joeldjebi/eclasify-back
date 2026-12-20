import { AppLanguage } from '../i18n/language';

/**
 * Types de pièce d'identité proposés (liste déroulante) pour la vérification d'identité des
 * intercesseurs et des serviteurs. Les clients envoient le code ; les anciennes versions de l'app
 * envoyaient un texte libre, encore accepté et affiché tel quel.
 */
export const ID_DOCUMENT_TYPES = [
  { code: 'CNI', fr: 'Carte nationale d’identité', en: 'National ID card' },
  { code: 'PASSPORT', fr: 'Passeport', en: 'Passport' },
  { code: 'DRIVING_LICENSE', fr: 'Permis de conduire', en: 'Driving licence' },
  { code: 'CONSULAR_CARD', fr: 'Carte consulaire', en: 'Consular card' },
  {
    code: 'ID_ATTESTATION',
    fr: 'Attestation d’identité',
    en: 'Identity certificate',
  },
] as const;

/** Liste traduite, pour les listes déroulantes de l'app et du site. */
export function idDocumentTypes(lang: AppLanguage) {
  return ID_DOCUMENT_TYPES.map((t) => ({
    code: t.code,
    label: lang === 'en' ? t.en : t.fr,
  }));
}

/** Libellé d'un type de pièce (code connu) ; un ancien texte libre est rendu tel quel. */
export function idTypeLabel(
  value: string | null | undefined,
  lang: AppLanguage = 'fr',
): string | null {
  if (!value) return null;
  const t = ID_DOCUMENT_TYPES.find((x) => x.code === value);
  return t ? (lang === 'en' ? t.en : t.fr) : value;
}

import { BranchRoleType, VerificationStatus } from '../generated/prisma/client';
import { slugify } from '../common/utils/slugify';

/**
 * Règles des profils « Serviteur de Dieu ».
 *
 * Un serviteur est une personne SANS église : celui qui dirige une église ou y prêche passe par
 * son ministère (back-office pro.). Être simplement fidèle ou abonné d'une église ne compte pas.
 */

export const SERVANT_NAME_MIN = 2;
export const SERVANT_NAME_MAX = 80;
export const SERVANT_BIO_MAX = 1000;
export const SERVANT_CITY_MAX = 60;
export const SERVANT_REPORT_REASON_MAX = 500;

/** Rôles qui font « avoir une église » : diriger (administrateurs) ou prêcher. */
export const PREACHING_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
  BranchRoleType.PREACHER,
];

/**
 * Églises qui comptent : toutes sauf celles refusées par le Super Admin. Une église en attente de
 * vérification compte déjà : la personne a choisi de passer par son ministère.
 */
export const CHURCH_STATUSES_THAT_COUNT: VerificationStatus[] = [
  VerificationStatus.PENDING,
  VerificationStatus.VERIFIED,
  VerificationStatus.SUSPENDED,
];

/**
 * Icônes des types de serviteurs. Chaque clé doit être connue des clients (sinon icône par défaut) :
 * - app : `servantIcon` dans eclasify-mobile/lib/features/servants/servant_widgets.dart ;
 * - site : `SERVANT_ICONS` dans eclasify-web/src/lib/servants.ts ;
 * - console : eclasify-front/src/pages/admin/servantIcons.ts.
 */
export const SERVANT_ICON_KEYS = [
  'book',
  'flame',
  'cross',
  'dove',
  'hands',
  'mic',
  'music',
  'star',
] as const;
export type ServantIconKey = (typeof SERVANT_ICON_KEYS)[number];

/** Réseaux acceptés sur un profil (liens https). */
export const SERVANT_LINK_KEYS = [
  'facebook',
  'youtube',
  'instagram',
  'tiktok',
  'website',
] as const;
export type ServantLinkKey = (typeof SERVANT_LINK_KEYS)[number];
export type ServantLinks = Partial<Record<ServantLinkKey, string>>;

/** Domaines attendus par réseau (le site web est libre). */
const LINK_HOSTS: Record<Exclude<ServantLinkKey, 'website'>, string[]> = {
  facebook: ['facebook.com', 'fb.com', 'fb.me'],
  youtube: ['youtube.com', 'youtu.be'],
  instagram: ['instagram.com'],
  tiktok: ['tiktok.com'],
};

export const INVALID_LINK_MESSAGE =
  'Un de vos liens n’est pas valide : collez l’adresse complète, qui commence par https://.';

/**
 * Nettoie les liens : garde les réseaux connus, retire les vides, exige https et le bon domaine.
 * Renvoie `null` s'il ne reste rien. Lève une Error (message ci-dessus) pour un lien invalide.
 */
export function normalizeLinks(raw: unknown): ServantLinks | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(INVALID_LINK_MESSAGE);
  }
  const out: ServantLinks = {};
  for (const key of SERVANT_LINK_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw new Error(INVALID_LINK_MESSAGE);
    const trimmed = value.trim();
    if (!trimmed) continue;
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(INVALID_LINK_MESSAGE);
    }
    if (url.protocol !== 'https:' || trimmed.length > 300) {
      throw new Error(INVALID_LINK_MESSAGE);
    }
    if (key !== 'website') {
      const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '');
      const ok = LINK_HOSTS[key].some(
        (h) => host === h || host.endsWith(`.${h}`),
      );
      if (!ok) throw new Error(INVALID_LINK_MESSAGE);
    }
    out[key] = url.toString();
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Base de l'adresse publique : « Prophète » + « Jean K. » → « prophete-jean-k ». Si le nom
 * commence déjà par le type (« Prophète Jean K. »), il n'est pas répété.
 */
export function servantSlugBase(typeName: string, displayName: string) {
  const type = slugify(typeName);
  const name = slugify(displayName);
  const full =
    type && !(name === type || name.startsWith(`${type}-`))
      ? `${type}-${name}`
      : name || type;
  return full.replace(/-+$/, '').slice(0, 90) || 'serviteur';
}

/**
 * Changements de statut permis au Super Admin. Valider demande aussi une identité soumise
 * (contrôlé à part). SUSPENDED → VERIFIED : réactivation.
 */
export const SERVANT_STATUS_TRANSITIONS: Record<
  VerificationStatus,
  VerificationStatus[]
> = {
  PENDING: [VerificationStatus.VERIFIED, VerificationStatus.REJECTED],
  VERIFIED: [VerificationStatus.SUSPENDED],
  SUSPENDED: [VerificationStatus.VERIFIED],
  REJECTED: [VerificationStatus.VERIFIED],
};

/**
 * Modification du profil par le serviteur : un changement de nom ou de type repasse en validation
 * (la page est masquée le temps de la vérification). Un profil refusé qui se corrige repasse en
 * attente. Un profil suspendu ne se modifie pas (renvoie null).
 */
export function statusAfterEdit(
  current: VerificationStatus,
  identityChanged: boolean,
): VerificationStatus | null {
  if (current === VerificationStatus.SUSPENDED) return null;
  if (current === VerificationStatus.REJECTED)
    return VerificationStatus.PENDING;
  if (identityChanged) return VerificationStatus.PENDING;
  return current;
}

/** Mots utiles d'un nom (3 lettres et plus, sans accents, sans titres) pour repérer les homonymes. */
const TITLES = new Set([
  'pasteur',
  'pastor',
  'prophete',
  'prophet',
  'apotre',
  'apostle',
  'eveque',
  'bishop',
  'reverend',
  'rev',
  'docteur',
  'dr',
  'frere',
  'soeur',
  'papa',
  'maman',
  'man',
]);
export function nameWords(...names: (string | null | undefined)[]): string[] {
  const words = new Set<string>();
  for (const name of names) {
    for (const w of slugify(name ?? '').split('-')) {
      if (w.length >= 3 && !TITLES.has(w)) words.add(w);
    }
  }
  return [...words].slice(0, 6);
}

/**
 * Un prédicateur d'église ressemble-t-il au demandeur ? Au moins deux mots du nom en commun, ou un
 * seul si le demandeur n'en a qu'un.
 */
export function looksLikeSameName(applicant: string[], preacher: string[]) {
  if (!applicant.length || !preacher.length) return false;
  const set = new Set(preacher);
  const common = applicant.filter((w) => set.has(w)).length;
  return common >= Math.min(2, applicant.length);
}

/**
 * Statut de la chaîne d'un serviteur, recopié de son profil : validé → la chaîne est VERIFIED
 * (ses contenus sont visibles) ; tout autre statut (attente, refus, suspension) → SUSPENDED
 * (contenus masqués, rien ne se publie).
 */
export function channelStatusFor(
  profile: VerificationStatus,
): VerificationStatus {
  return profile === VerificationStatus.VERIFIED
    ? VerificationStatus.VERIFIED
    : VerificationStatus.SUSPENDED;
}

/** Limite de durée d'un enseignement envoyé par un serviteur, en secondes, selon le pays du profil. */
export function servantDurationLimits(country: {
  servantAudioMaxMinutes: number;
  servantVideoMaxMinutes: number;
}) {
  return {
    audioMaxSec: country.servantAudioMaxMinutes * 60,
    videoMaxSec: country.servantVideoMaxMinutes * 60,
  };
}

/** Message de refus d'une durée trop longue (« Votre vidéo dépasse 30 minutes. »). */
export function durationExceededMessage(
  kind: 'AUDIO' | 'VIDEO',
  maxSec: number,
): string {
  const minutes = Math.round(maxSec / 60);
  return `Votre ${kind === 'VIDEO' ? 'vidéo' : 'audio'} dépasse ${minutes} minute${minutes > 1 ? 's' : ''}.`;
}

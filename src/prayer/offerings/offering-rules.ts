/** Longueur maximale du message du fidèle à l'intercesseur. */
export const OFFERING_MESSAGE_MAX = 280;

/** Nom montré à l'intercesseur quand l'offrande est anonyme (ou que le fidèle n'a pas de prénom). */
export function offeringDonorLabel(
  firstName: string | null | undefined,
  anonymous: boolean,
  lang: 'fr' | 'en' = 'fr',
): string {
  const name = !anonymous ? firstName?.trim() : null;
  return name || (lang === 'en' ? 'A believer' : 'Un fidèle');
}

export interface OfferingEligibilityInput {
  requestStatus: string;
  /** Un témoignage d'exaucement existe (quel que soit son statut de publication). */
  hasTestimony: boolean;
  /** Engagement de l'intercesseur sur cette demande ; null = jamais engagé. */
  commitment: { endReason: string | null } | null;
  intercessorStatus: string;
}

export type OfferingBlock =
  | 'NOT_ANSWERED'
  | 'NO_TESTIMONY'
  | 'NOT_COMMITTED'
  | 'WITHDRAWN'
  | 'INTERCESSOR_INACTIVE';

/**
 * Une offrande n'est possible que si la demande est exaucée ET témoignée, à un intercesseur engagé
 * sur cette demande (engagement non retiré volontairement) dont le profil est validé (pas suspendu).
 * Renvoie le premier motif de blocage, ou null si l'offrande est permise.
 */
export function offeringBlock(
  i: OfferingEligibilityInput,
): OfferingBlock | null {
  if (i.requestStatus !== 'ANSWERED') return 'NOT_ANSWERED';
  if (!i.hasTestimony) return 'NO_TESTIMONY';
  if (!i.commitment) return 'NOT_COMMITTED';
  if (i.commitment.endReason === 'WITHDRAWN') return 'WITHDRAWN';
  if (i.intercessorStatus !== 'VERIFIED') return 'INTERCESSOR_INACTIVE';
  return null;
}

export const OFFERING_BLOCK_MESSAGES: Record<OfferingBlock, string> = {
  NOT_ANSWERED:
    'Vous pourrez faire une offrande une fois votre prière exaucée et votre témoignage écrit.',
  NO_TESTIMONY:
    'Écrivez d’abord votre témoignage d’exaucement pour pouvoir faire une offrande.',
  NOT_COMMITTED: 'Cet intercesseur n’a pas prié pour ce sujet.',
  WITHDRAWN: 'Cet intercesseur n’a pas prié pour ce sujet.',
  INTERCESSOR_INACTIVE:
    'Cet intercesseur ne peut pas recevoir d’offrande pour le moment.',
};

/** Montants de l'écran de retrait d'un intercesseur. */
export function walletAmounts(input: {
  /** Somme du registre (les montants réservés par un retrait en cours sont déjà débités). */
  ledger: number;
  /** Somme des écritures déjà disponibles. */
  available: number;
  /** Retraits en cours (REQUESTED, APPROVED, PROCESSING). */
  reserved: number;
}) {
  return {
    // Fonds détenus, réserve des retraits en cours comprise (comme pour les ministères)
    balance: input.ledger + input.reserved,
    available: Math.max(0, input.available),
    pending: input.reserved,
  };
}

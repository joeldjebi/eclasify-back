import { PaymentType } from '../generated/prisma/client';

/**
 * Chemin de retour du navigateur après le paiement FineoPay, selon le type de paiement. Il sert
 * aussi de PREUVE : un succès n'est retenu que si l'adresse de retour du lien payé chez FineoPay
 * contient le chemin de CE paiement (donc payé sur NOTRE lien, pour CE type). Un paiement boutique
 * ne peut donc pas être validé avec un lien de semence, ni l'inverse.
 */
export function returnPathFor(type: PaymentType, paymentId: string): string {
  if (type === PaymentType.PURCHASE) return `/boutique/retour/${paymentId}`;
  if (type === PaymentType.INTERCESSOR_OFFERING) {
    return `/offrande/retour/${paymentId}`;
  }
  return `/semer/retour/${paymentId}`;
}

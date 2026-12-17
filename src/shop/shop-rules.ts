import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Durée de la réservation du stock pendant le paiement. */
export const RESERVATION_MINUTES = 30;
export const MAX_IMAGES = 6;
/** Quantité maximale par commande quand le ministère n'a pas fixé de limite (garde-fou). */
export const HARD_MAX_PER_ORDER = 100;
/** Quantité de stock affichée au maximum aux fidèles (pas de chiffre exact au-delà). */
export const DISPLAY_STOCK_CAP = 20;

const NUMBER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Code de retrait : sans caractères ambigus (ni 0/O, 1/I, ni L). */
export const PICKUP_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PICKUP_CODE_LENGTH = 6;

function pick(chars: string, n: number): string {
  const bytes = randomBytes(n);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** Numéro lisible : CMD-XXXXXX. */
export function newOrderNumber(): string {
  return `CMD-${pick(NUMBER_CHARS, 6)}`;
}

export function newPickupCode(): string {
  return pick(PICKUP_CHARS, PICKUP_CODE_LENGTH);
}

/** Saisie du code : majuscules, sans espaces ni tirets. */
export function normalizePickupCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

/** Clé d'une photo de produit : appartient au dossier boutique du ministère. */
export function productImagePrefix(organizationId: string): string {
  return `organizations/${organizationId}/shop/`;
}

/**
 * Jeton de retrait signé (QR) : `<orderId>.<signature>`. La signature est un HMAC-SHA256 de
 * l'identifiant de la commande et de son code de retrait : il change si le code change et ne se
 * fabrique pas sans le secret du serveur.
 */
export function signPickupToken(
  secret: string,
  orderId: string,
  pickupCode: string,
): string {
  const sig = createHmac('sha256', secret)
    .update(`shop-pickup|${orderId}|${pickupCode}`)
    .digest('base64url');
  return `${orderId}.${sig}`;
}

/** Identifiant de commande lu dans un jeton (sans le croire : la signature est à vérifier ensuite). */
export function pickupTokenOrderId(token: string): string | null {
  const [id, sig, extra] = token.trim().split('.');
  return id && sig && extra === undefined ? id : null;
}

export function isValidPickupToken(
  secret: string,
  token: string,
  orderId: string,
  pickupCode: string,
): boolean {
  const expected = signPickupToken(secret, orderId, pickupCode);
  const a = Buffer.from(expected);
  const b = Buffer.from(token.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Nombre de décimales d'un montant. */
export function decimalsOf(value: number): number {
  const s = String(value);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

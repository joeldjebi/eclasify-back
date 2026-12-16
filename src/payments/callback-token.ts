import { createHash, timingSafeEqual } from 'node:crypto';

/** Comparaison à temps constant de deux textes (empreintes SHA-256 : longueurs égales). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Jeton présenté par FineoPay : en-tête `X-Callback-Token`, `X-Fineopay-Token` ou
 * `Authorization: Bearer …`, à défaut `?token=` dans l'adresse de callback déclarée.
 * Le mode exact est à confirmer (docs/fineopay-a-confirmer.md).
 */
export function presentedToken(
  headers: Record<string, string | string[] | undefined>,
  query: Record<string, unknown>,
): string | undefined {
  const one = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;
  const direct =
    one(headers['x-callback-token']) ?? one(headers['x-fineopay-token']);
  if (direct) return direct.trim();
  const auth = one(headers['authorization']);
  const bearer = auth && /^Bearer\s+(\S+)$/i.exec(auth);
  if (bearer) return bearer[1];
  const q = query['token'];
  return typeof q === 'string' && q ? q : undefined;
}

export function isValidCallbackToken(
  expected: string | undefined,
  presented: string | undefined,
): boolean {
  if (!expected || !presented) return false;
  return safeEqual(expected, presented);
}

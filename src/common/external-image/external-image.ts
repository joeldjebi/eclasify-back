import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';

/** Longueur maximale d'un lien d'image externe. */
export const EXTERNAL_IMAGE_MAX_LENGTH = 1000;

export const INVALID_IMAGE_URL_MESSAGE =
  'Ce lien d’image n’est pas valide : utilisez une adresse https:// publique (1000 caractères au maximum, sans identifiant dans le lien).';
export const NOT_AN_IMAGE_MESSAGE =
  'Ce lien ne mène pas à une image : vérifiez-le et réessayez.';

/** Vrai si la valeur est un lien http(s) (et non une clé de stockage). */
export function isExternalImageRef(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** Vrai si l'adresse IP (v4 ou v6) est privée, locale ou réservée : jamais jointe par le serveur. */
export function isPrivateIp(ip: string): boolean {
  const addr = ip.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = isIP(addr);
  if (kind === 4) {
    const [a, b] = addr.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // partage d'adresses opérateur (CGNAT)
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast et réservé
    );
  }
  if (kind === 6) {
    if (addr === '::' || addr === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
    if (mapped) return isPrivateIp(mapped[1]);
    if (addr.startsWith('::ffff:')) return true; // forme hexadécimale d'une IPv4 : on refuse par prudence
    return (
      /^f[cd]/.test(addr) || // fc00::/7 (adresses locales uniques)
      /^fe[89ab]/.test(addr) || // fe80::/10
      addr.startsWith('ff') // multicast
    );
  }
  return false;
}

/**
 * Contrôle de forme d'un lien d'image : https uniquement, 1000 caractères au plus, sans
 * identifiants, pas de localhost, de `.local`/`.internal` ni d'adresse IP privée.
 * Renvoie le lien nettoyé (espaces retirés) ou `null` s'il est refusé.
 */
export function parseExternalImageUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > EXTERNAL_IMAGE_MAX_LENGTH || /\s/.test(value)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  if (isIP(host.replace(/^\[|\]$/g, ''))) {
    return isPrivateIp(host) ? null : url;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  ) {
    return null;
  }
  return url;
}

/** Valide un lien d'image externe et le renvoie nettoyé ; sinon 400. */
export function assertExternalImageUrl(raw: unknown): string {
  if (!parseExternalImageUrl(raw)) {
    throw new BadRequestException(INVALID_IMAGE_URL_MESSAGE);
  }
  return (raw as string).trim();
}

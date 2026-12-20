import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  type CipherGCM,
  type DecipherGCM,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';

/** Clé de 32 octets : base64 (44 caractères) ou hexadécimale (64 caractères). */
export function parsePrayerKey(raw: string): Buffer {
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('PRAYER_ENCRYPTION_KEY doit contenir 32 octets.');
  }
  return key;
}

/**
 * Chiffrement AES-256-GCM. Format stocké : `v1.<iv>.<tag>.<texte chiffré>` (base64).
 * Le contexte (identifiant de la ligne + usage) est authentifié : un texte copié vers
 * une autre demande ne se déchiffre pas.
 */
export function encryptText(key: Buffer, plain: string, context: string) {
  const iv = randomBytes(12);
  const cipher: CipherGCM = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    data.toString('base64'),
  ].join('.');
}

export function decryptText(key: Buffer, stored: string, context: string) {
  const [version, iv, tag, data] = stored.split('.');
  if (version !== 'v1' || !iv || !tag || data === undefined) {
    throw new Error('Format de texte chiffré inconnu.');
  }
  const decipher: DecipherGCM = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64'),
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

@Injectable()
export class PrayerCrypto {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    this.key = parsePrayerKey(
      config.get('PRAYER_ENCRYPTION_KEY', { infer: true }),
    );
  }

  encryptText(requestId: string, plain: string) {
    return encryptText(this.key, plain, `prayer:${requestId}`);
  }
  decryptText(requestId: string, stored: string) {
    return decryptText(this.key, stored, `prayer:${requestId}`);
  }
  encryptNote(requestId: string, plain: string) {
    return encryptText(this.key, plain, `prayer-note:${requestId}`);
  }
  decryptNote(requestId: string, stored: string) {
    return decryptText(this.key, stored, `prayer-note:${requestId}`);
  }
  /** Numéro de pièce d'identité d'un intercesseur (contexte lié au profil : non transposable). */
  encryptKycNumber(intercessorId: string, plain: string) {
    return encryptText(this.key, plain, `kyc-id:${intercessorId}`);
  }
  decryptKycNumber(intercessorId: string, stored: string) {
    return decryptText(this.key, stored, `kyc-id:${intercessorId}`);
  }
  /** Numéro de pièce d'un serviteur (contexte distinct de celui des intercesseurs). */
  encryptServantKycNumber(servantId: string, plain: string) {
    return encryptText(this.key, plain, `servant-kyc-id:${servantId}`);
  }
  decryptServantKycNumber(servantId: string, stored: string) {
    return decryptText(this.key, stored, `servant-kyc-id:${servantId}`);
  }
}

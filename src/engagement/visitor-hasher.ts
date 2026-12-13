import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { Env } from '../config/env.validation';

/** Identifiant d'appareil envoyé par l'app (généré à l'installation). */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Empreintes à sens unique (HMAC-SHA256) des adresses IP et identifiants d'appareil :
 * elles permettent de dédoublonner sans jamais stocker la donnée brute.
 */
@Injectable()
export class VisitorHasher {
  private readonly secret: string;

  constructor(config: ConfigService<Env, true>) {
    this.secret =
      config.get('ANALYTICS_HASH_SECRET', { infer: true }) ??
      `analytics:${config.get('JWT_ACCESS_SECRET', { infer: true })}`;
  }

  /** Empreinte de 32 caractères hexadécimaux, ex : hash('ip', '1.2.3.4'). */
  hash(kind: 'ip' | 'device' | 'user', value: string): string {
    return createHmac('sha256', this.secret)
      .update(`${kind}:${value}`)
      .digest('hex')
      .slice(0, 32);
  }

  ip(ip: string | undefined | null): string | null {
    return ip ? this.hash('ip', ip) : null;
  }

  device(deviceId: string | undefined | null): string | null {
    return deviceId ? this.hash('device', deviceId) : null;
  }
}

/** Jour civil (UTC, qui est aussi l'heure d'Abidjan) d'une date, pour les colonnes DATE. */
export function utcDay(date = new Date()): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

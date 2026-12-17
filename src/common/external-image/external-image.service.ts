import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import {
  assertExternalImageUrl,
  INVALID_IMAGE_URL_MESSAGE,
  isPrivateIp,
  NOT_AN_IMAGE_MESSAGE,
  parseExternalImageUrl,
} from './external-image';

const TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;

/**
 * Accepte un lien d'image externe (https) : contrôle de forme, puis contrôle léger que le lien
 * répond par une image. Si le réseau fait défaut (délai, DNS, serveur muet), le lien est accepté
 * avec un avertissement dans les journaux. Aucune requête n'est faite vers une adresse privée :
 * le nom est résolu et chaque adresse vérifiée, à chaque redirection.
 */
@Injectable()
export class ExternalImageService {
  private readonly logger = new Logger(ExternalImageService.name);

  /** Valide un lien ; renvoie le lien nettoyé. Lève 400 s'il est refusé ou n'est pas une image. */
  async assertUsable(raw: unknown): Promise<string> {
    const url = assertExternalImageUrl(raw);
    await this.probe(url);
    return url;
  }

  private async probe(initial: string): Promise<void> {
    let current = initial;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const parsed = parseExternalImageUrl(current);
        if (!parsed) throw new BadRequestException(INVALID_IMAGE_URL_MESSAGE);
        const addresses = await lookup(
          parsed.hostname.replace(/^\[|\]$/g, ''),
          { all: true },
        );
        if (
          addresses.length === 0 ||
          addresses.some((a) => isPrivateIp(a.address))
        ) {
          throw new BadRequestException(INVALID_IMAGE_URL_MESSAGE);
        }
        let res = await this.request(current, 'HEAD');
        if ([400, 403, 405, 501].includes(res.status)) {
          res = await this.request(current, 'GET');
        }
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location');
          if (!location) return;
          current = new URL(location, current).toString();
          continue;
        }
        if (res.status === 404 || res.status === 410) {
          throw new BadRequestException(NOT_AN_IMAGE_MESSAGE);
        }
        if (res.status >= 200 && res.status < 300) {
          const type = (res.headers.get('content-type') ?? '').toLowerCase();
          if (type && !type.startsWith('image/')) {
            throw new BadRequestException(NOT_AN_IMAGE_MESSAGE);
          }
          return;
        }
        this.logger.warn(
          `Lien d'image accepté sans vérification (statut ${res.status}) : ${initial}`,
        );
        return;
      }
      this.logger.warn(
        `Lien d'image : trop de redirections, accepté : ${initial}`,
      );
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(
        `Lien d'image accepté sans vérification (réseau : ${(err as Error).message}) : ${initial}`,
      );
    }
  }

  private async request(url: string, method: 'HEAD' | 'GET') {
    const res = await fetch(url, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'User-Agent': 'Eclesify-ImageCheck/1.0',
        Accept: 'image/*',
        ...(method === 'GET' ? { Range: 'bytes=0-0' } : {}),
      },
    });
    // On ne lit jamais le corps : on libère la connexion
    void res.body?.cancel().catch(() => undefined);
    return res;
  }
}

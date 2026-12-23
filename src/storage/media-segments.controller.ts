import {
  Controller,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { StorageService } from './storage.service';

/** Durée de conservation par le lecteur (le lien change chaque heure ; un segment ne change jamais). */
const MAX_AGE = 24 * 60 * 60;

/**
 * Début des flux HLS servi par le cache des médias (fichier d'initialisation et premiers
 * segments), via des liens signés qui expirent : la lecture démarre sans attendre le stockage
 * (~1 s par fichier). Sans limite de débit (un lecteur enchaîne les demandes) ; ouvert à toutes
 * les origines (hls.js lit les segments avec fetch, le lien signé protège le contenu).
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('seg')
export class MediaSegmentsController {
  private readonly logger = new Logger(MediaSegmentsController.name);

  constructor(private readonly storage: StorageService) {}

  @Get(':token/:name')
  async serve(
    @Param('token') token: string,
    @Query('e') expires: string,
    @Query('s') signature: string,
    @Res() res: Response,
  ) {
    const cache = this.storage.mediaCache;
    if (!cache) throw new NotFoundException();
    const key = cache.verify(token, Number(expires), signature ?? '');
    if (!key) throw new ForbiddenException('Lien invalide ou expiré.');
    res.set('Access-Control-Allow-Origin', '*');

    let path: string;
    try {
      path = await cache.file(key);
    } catch (e) {
      // Fichier introuvable ou stockage injoignable : le lien direct du stockage décide
      this.logger.warn(`Segment ${key} non mis en cache : ${String(e)}`);
      const remaining = Math.max(
        60,
        Number(expires) - Math.floor(Date.now() / 1000),
      );
      return res.redirect(302, await cache.directUrl(key, remaining));
    }
    res.sendFile(path, {
      maxAge: MAX_AGE * 1000,
      headers: {
        'Content-Type': cache.contentType(key),
        'Cache-Control': `private, max-age=${MAX_AGE}`,
      },
    });
  }
}

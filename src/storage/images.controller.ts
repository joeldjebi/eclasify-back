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

/** Durée de conservation des images par le navigateur et l'app (le lien change chaque heure). */
const BROWSER_MAX_AGE = 24 * 60 * 60;

/**
 * Images servies par le cache du serveur ([ImageCache]), via des liens signés qui expirent.
 * Sans limite de débit : un écran affiche des dizaines d'images, et beaucoup de fidèles
 * partagent l'adresse IP de leur opérateur mobile.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('img')
export class ImagesController {
  private readonly logger = new Logger(ImagesController.name);

  constructor(private readonly storage: StorageService) {}

  @Get(':token/:name')
  async serve(
    @Param('token') token: string,
    @Query('e') expires: string,
    @Query('s') signature: string,
    @Res() res: Response,
  ) {
    const cache = this.storage.imageCache;
    if (!cache) throw new NotFoundException();
    const key = cache.verify(token, Number(expires), signature ?? '');
    if (!key) throw new ForbiddenException('Lien invalide ou expiré.');

    let path: string;
    try {
      path = await cache.file(key);
    } catch (e) {
      // Image introuvable ou stockage injoignable : le lien direct du stockage décide
      this.logger.warn(`Image ${key} non mise en cache : ${String(e)}`);
      const remaining = Math.max(
        60,
        Number(expires) - Math.floor(Date.now() / 1000),
      );
      return res.redirect(302, await cache.directUrl(key, remaining));
    }
    res.sendFile(path, {
      maxAge: BROWSER_MAX_AGE * 1000,
      headers: {
        'Content-Type': cache.contentType(key),
        'Cache-Control': `private, max-age=${BROWSER_MAX_AGE}`,
      },
    });
  }
}

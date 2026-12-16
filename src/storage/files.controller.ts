import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Response } from 'express';
import { existsSync } from 'node:fs';
import { Public } from '../common/decorators/public.decorator';
import { LocalStorageDriver } from './local-storage.driver';
import { StorageService } from './storage.service';

/** Sert les fichiers du stockage local via des liens signés (mode local uniquement). */
@ApiExcludeController()
@Public()
@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  @Get([':token', ':token/:name'])
  serve(
    @Param('token') token: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Res() res: Response,
  ) {
    const driver = this.storage.driver;
    if (!(driver instanceof LocalStorageDriver)) throw new NotFoundException();

    const key = driver.verify(token, Number(expires), signature ?? '');
    if (!key) throw new ForbiddenException('Lien invalide ou expiré.');

    const path = driver.pathFor(key);
    if (!existsSync(path)) throw new NotFoundException();
    // sendFile gère les requêtes partielles (Range), utiles au lecteur audio
    res.sendFile(path, { maxAge: 0 });
  }
}

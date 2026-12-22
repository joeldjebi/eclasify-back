import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import {
  AddFeedDto,
  CreateLinksImportDto,
  UpdateImportSourceDto,
} from './dto/imports.dto';
import { ImportsService } from './imports.service';

/**
 * Import d'enseignements existants, sans développement chez le ministère : podcast (flux RSS,
 * propriété prouvée par un code, nouveaux épisodes synchronisés) ou liste de liens (Excel, CSV,
 * Google Drive, Dropbox). Chaque épisode devient un brouillon à relire puis publier.
 */
@ApiTags('Import')
@ApiBearerAuth()
@Controller()
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  /** Sources d'import de la branche, avec leur avancement. */
  @Get('branches/:branchId/imports')
  list(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ) {
    return this.imports.list(user.id, branchId);
  }

  /** Ajoute un podcast : aperçu et code de vérification (rien n'est importé avant la vérification). */
  @Post('branches/:branchId/imports/feeds')
  addFeed(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: AddFeedDto,
  ) {
    return this.imports.addFeed(user.id, branchId, dto.url, dto.language);
  }

  /** Importe une liste de liens (droits attestés). */
  @Post('branches/:branchId/imports/links')
  addLinks(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateLinksImportDto,
  ) {
    return this.imports.addLinks(user.id, branchId, dto);
  }

  /** Détail d'un import et de ses épisodes. */
  @Get('imports/:id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(user.id, id);
  }

  /** Vérifie la propriété du podcast (code dans sa description), puis lance l'import. */
  @Post('imports/:id/verify')
  @HttpCode(200)
  verify(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.verify(user.id, id);
  }

  /** Synchronisation, pause, langue. */
  @Patch('imports/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateImportSourceDto,
  ) {
    return this.imports.update(user.id, id, dto);
  }

  /** Relance les épisodes en échec. */
  @Post('imports/:id/retry')
  @HttpCode(200)
  retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.retry(user.id, id);
  }

  /** Supprime l'import (les brouillons déjà créés restent). */
  @Delete('imports/:id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.remove(user.id, id);
  }
}

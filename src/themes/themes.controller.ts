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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { AppLanguage } from '../common/i18n/language';
import { Lang } from '../common/i18n/request-language';
import { NonEmptyQueryDto } from '../common/dto/non-empty-query.dto';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { CreateThemeDto, UpdateThemeDto } from './dto/theme.dto';
import { ThemesService } from './themes.service';

/** Thèmes de besoin, pour les puces de l'accueil et le filtre du catalogue. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog/themes')
export class CatalogThemesController {
  constructor(private readonly themes: ThemesService) {}

  /**
   * Thèmes actifs, dans l'ordre, avec `teachingCount` (enseignements visibles).
   * `?nonEmpty=true` : seulement ceux qui ont au moins un enseignement visible (Explorer, accueil).
   * Sans paramètre, tous les thèmes actifs (choix des thèmes dans le back-office).
   * `name` est dans la langue de la requête (`?lang`, Accept-Language…).
   */
  @Get()
  list(@Query() query: NonEmptyQueryDto, @Lang() lang: AppLanguage) {
    return this.themes.listPublic(query.nonEmpty === true, lang);
  }
}

/** Gestion des thèmes par le Super Admin. */
@ApiTags('Super Admin — Thèmes')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/themes')
export class AdminThemesController {
  constructor(private readonly themes: ThemesService) {}

  @Get()
  list() {
    return this.themes.listAll();
  }

  @Post()
  create(@Body() dto: CreateThemeDto, @CurrentUser() user: AuthUser) {
    return this.themes.create(dto, user.id);
  }

  /** Modifier un thème ; isActive=false le masque sans le retirer des enseignements. */
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateThemeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.themes.update(id, dto, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.themes.remove(id, user.id);
  }
}

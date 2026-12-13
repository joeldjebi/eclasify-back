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
import { Public } from '../common/decorators/public.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { CreateThemeDto, UpdateThemeDto } from './dto/theme.dto';
import { ThemesService } from './themes.service';

/** Thèmes de besoin, pour les puces de l'accueil et le filtre du catalogue. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog/themes')
export class CatalogThemesController {
  constructor(private readonly themes: ThemesService) {}

  /** Thèmes actifs, dans l'ordre, avec `teachingCount` (enseignements visibles). */
  @Get()
  list() {
    return this.themes.listPublic();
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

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
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { CreateNeedDto, ReorderNeedsDto, UpdateNeedDto } from './dto/need.dto';
import { NEED_ICON_KEYS } from './need-icons';
import { NeedsAdminService } from './needs-admin.service';

/** « Pour ce que vous vivez » : besoins gérés par le Super Admin (public : /catalog/needs). */
@ApiTags('Super Admin — Besoins')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/needs')
export class AdminNeedsController {
  constructor(private readonly needs: NeedsAdminService) {}

  /**
   * Tous les besoins, actifs ou non, dans l'ordre : champs FR et EN (`labelEn`/`shortLabelEn`
   * null = à traduire), thème lié `{ id, slug, name, isActive }` et `teachingCount`
   * (enseignements visibles du thème).
   */
  @Get()
  list() {
    return this.needs.listAll();
  }

  /** Icônes autorisées (`iconKey`). */
  @Get('icons')
  icons() {
    return NEED_ICON_KEYS;
  }

  /** Créer un besoin ; `slug` généré à partir du libellé court s'il manque. */
  @Post()
  create(@Body() dto: CreateNeedDto, @CurrentUser() user: AuthUser) {
    return this.needs.create(dto, user.id);
  }

  /** Nouvel ordre d'affichage ; renvoie la liste à jour. */
  @Put('order')
  reorder(@Body() dto: ReorderNeedsDto, @CurrentUser() user: AuthUser) {
    return this.needs.reorder(dto.ids, user.id);
  }

  /** Modifier un besoin ; isActive=false le masque sans le supprimer. */
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateNeedDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.needs.update(id, dto, user.id);
  }

  /** Suppression définitive (le thème et ses messages ne sont pas touchés). */
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.needs.remove(id, user.id);
  }
}

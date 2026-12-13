import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CatalogService } from './catalog.service';
import {
  ListenDto,
  PublicOrganizationQueryDto,
  PublicOrganizationsQueryDto,
  PublicTeachingsQueryDto,
} from './dto/teachings-query.dto';

/** Catalogue public, pour l'app mobile. Seuls les ministères vérifiés apparaissent. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('organizations')
  listOrganizations(@Query() query: PublicOrganizationsQueryDto) {
    return this.catalog.listOrganizations(query);
  }

  /** Page d'un ministère : branches et séries. */
  @Get('organizations/:slug')
  findOrganization(
    @Param('slug') slug: string,
    @Query() query: PublicOrganizationQueryDto,
  ) {
    return this.catalog.findOrganization(slug, query.seed);
  }

  /** Enseignements publiés, du plus récent au plus ancien, avec filtres. */
  @Get('teachings')
  listTeachings(@Query() query: PublicTeachingsQueryDto) {
    return this.catalog.listTeachings(query);
  }

  /** Détail d'un enseignement avec son lien d'écoute temporaire (streamUrl). */
  @Get('teachings/:id')
  findTeaching(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.findTeaching(id);
  }

  @Get('series/:id')
  findSeries(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.findSeries(id);
  }

  /** Enregistrer une écoute (avec ou sans compte). */
  @Post('teachings/:id/listens')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async listen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ListenDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    await this.catalog.recordListen(id, user?.id, dto.secondsListened);
  }
}

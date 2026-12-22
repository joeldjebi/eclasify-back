import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CatalogService } from './catalog.service';
import { ReportTeachingDto } from './dto/teaching-report.dto';
import { TeachingReportsService } from './teaching-reports.service';
import {
  DownloadDto,
  ListenDto,
  PublicOrganizationQueryDto,
  PublicOrganizationsQueryDto,
  PublicSeriesQueryDto,
  PublicTeachingsQueryDto,
  QualifyListenDto,
} from './dto/teachings-query.dto';

/** Catalogue public, pour l'app mobile. Seuls les ministères vérifiés apparaissent. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('organizations')
  listOrganizations(
    @Query() query: PublicOrganizationsQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.catalog.listOrganizations(query, user?.id);
  }

  /** Page d'un ministère : branches, prédicateurs et séries. */
  @Get('organizations/:slug')
  findOrganization(
    @Param('slug') slug: string,
    @Query() query: PublicOrganizationQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.catalog.findOrganization(slug, query.seed, user?.id);
  }

  /** Enseignements publiés, du plus récent au plus ancien, avec filtres (dont `theme`). */
  @Get('teachings')
  listTeachings(
    @Query() query: PublicTeachingsQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.catalog.listTeachings(query, user?.id);
  }

  /** Détail d'un enseignement avec son lien d'écoute temporaire (streamUrl). */
  @Get('teachings/:id')
  findTeaching(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.catalog.findTeaching(id, user?.id);
  }

  /** Séries publiques avec filtres (ex : `type=DRAMA`), les plus récentes d'abord. */
  @Get('series')
  listSeries(@Query() query: PublicSeriesQueryDto) {
    return this.catalog.listSeries(query);
  }

  @Get('series/:id')
  findSeries(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.catalog.findSeries(id, user?.id);
  }

  /**
   * Enregistrer une écoute (avec ou sans compte). Avec `positionSec`, compte aussi une
   * écoute qualifiée si le seuil est atteint (une par compte, sinon par `deviceId`, par jour).
   */
  @Post('teachings/:id/listens')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async listen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ListenDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    await this.catalog.recordListen(
      id,
      { userId: user?.id, deviceId: dto.deviceId, ip: req.ip },
      dto.secondsListened,
      dto.positionSec,
    );
  }

  /**
   * Signaler la progression d'une écoute (fidèle anonyme ou connecté) : renvoie
   * `{ qualified, counted }` — qualifiée (≥ 25 % ou ≥ 10 min), comptée (première fois aujourd'hui).
   * Les fidèles connectés peuvent aussi se contenter de PUT /me/progress/:id.
   */
  @Post('teachings/:id/listens/qualify')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  qualify(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QualifyListenDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    return this.catalog.qualifyListen(
      id,
      { userId: user?.id, deviceId: dto.deviceId, ip: req.ip },
      dto.positionSec,
    );
  }

  /**
   * Signaler un téléchargement hors ligne réussi (avec ou sans compte) : renvoie
   * `{ counted, downloadCount }`. Une personne n'est comptée qu'une fois par enseignement
   * (compte, sinon `deviceId`, sinon adresse IP) ; l'équipe de l'église n'est pas comptée.
   * Avec `language` (optionnelle), renvoie aussi le fichier hors ligne de cette langue :
   * `{ language, downloadUrl, downloadSize }` (doublage publié si disponible, sinon l'original).
   */
  @Post('teachings/:id/downloads')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  download(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DownloadDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    return this.catalog.recordDownload(
      id,
      { userId: user?.id, deviceId: dto.deviceId, ip: req.ip },
      dto.language,
    );
  }
}

/** Signalement d'un enseignement (connexion requise). */
@ApiTags('Catalogue (app mobile)')
@ApiBearerAuth()
@Controller('catalog')
export class TeachingReportsController {
  constructor(private readonly reports: TeachingReportsService) {}

  /** Signaler un enseignement visible (un signalement par personne) : `{ reported: true }`. */
  @Post('teachings/:id/report')
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportTeachingDto,
  ) {
    return this.reports.report(user.id, id, dto);
  }
}

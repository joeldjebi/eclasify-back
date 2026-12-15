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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import {
  CreateSeriesDto,
  ReorderEpisodesDto,
  SeriesQueryDto,
  UpdateSeriesDto,
} from './dto/series.dto';
import {
  CreateTeachingDto,
  PublishTeachingDto,
  RejectTeachingDto,
  UpdateTeachingDto,
} from './dto/teaching.dto';
import {
  BranchTeachingsQueryDto,
  OrganizationTeachingsQueryDto,
} from './dto/teachings-query.dto';
import { AudienceService } from './audience.service';
import { DashboardService } from './dashboard.service';
import { AudienceQueryDto } from './dto/audience-query.dto';
import { DashboardQueryDto } from './dto/dashboard-query.dto';
import {
  PublishSeriesDraftDto,
  SaveSeriesDraftDto,
} from './dto/series-draft.dto';
import { SeriesDraftsService } from './series-drafts.service';
import { SeriesService } from './series.service';
import { TeachingsService } from './teachings.service';

/** Back-office : enseignements, séries et podcasts. */
@ApiTags('Enseignements (back-office)')
@ApiBearerAuth()
@Controller()
export class TeachingsController {
  constructor(
    private readonly teachings: TeachingsService,
    private readonly series: SeriesService,
    private readonly seriesDrafts: SeriesDraftsService,
    private readonly dashboard: DashboardService,
    private readonly audience: AudienceService,
  ) {}

  /** Tableau de bord : enseignements par statut, écoutes par jour, les plus écoutés. */
  @Get('organizations/:orgId/dashboard')
  getDashboard(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: DashboardQueryDto,
  ) {
    return this.dashboard.get(user.id, orgId, query.days);
  }

  /**
   * Audience par enseignement sur 7, 30 ou 90 jours (hors équipe) : écoutes, auditeurs uniques,
   * J'aime, partages ouverts, commentaires, taux d'écoute complète. Tri serveur sur toutes les colonnes.
   */
  @Get('organizations/:orgId/audience')
  getAudience(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: AudienceQueryDto,
  ) {
    return this.audience.list(user.id, orgId, query);
  }

  // ── Séries et podcasts ──────────────────────

  /** Séries de la branche (tableau) ; filtres facultatifs search, type, sort, order. */
  @Get('branches/:branchId/series')
  listSeries(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: SeriesQueryDto,
  ) {
    return this.series.list(user.id, branchId, query);
  }

  /** Créer une série ou un podcast (responsable de la branche). */
  @Post('branches/:branchId/series')
  createSeries(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateSeriesDto,
  ) {
    return this.series.create(user.id, branchId, dto);
  }

  @Patch('series/:id')
  updateSeries(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSeriesDto,
  ) {
    return this.series.update(user.id, id, dto);
  }

  /** Supprimer une série vide (responsable de la branche). */
  @Delete('series/:id')
  @HttpCode(204)
  async removeSeries(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.series.remove(user.id, id);
  }

  /** Réordonner les épisodes : `teachingIds` dans l'ordre voulu (numéros 1, 2, 3…). */
  @Patch('series/:id/episodes')
  reorderEpisodes(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderEpisodesDto,
  ) {
    return this.series.reorderEpisodes(user.id, id, dto);
  }

  // ── Envoi groupé d'épisodes (brouillon enregistré à chaque étape) ──

  /** Mes envois groupés en cours dans l'organisation (« Reprendre le brouillon… »). */
  @Get('organizations/:orgId/series-drafts')
  listSeriesDrafts(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.seriesDrafts.listMine(user.id, orgId);
  }

  /** Mon brouillon d'envoi groupé pour cette série : `{ draft }` (null s'il n'y en a pas). */
  @Get('series/:id/draft')
  async getSeriesDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return { draft: await this.seriesDrafts.get(user.id, id) };
  }

  /**
   * Enregistrer le brouillon : liste complète des épisodes dans l'ordre (id renvoyé = mise à
   * jour, sans id = création), choix de publication et valeurs par défaut. Idempotent.
   */
  @Put('series/:id/draft')
  saveSeriesDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveSeriesDraftDto,
  ) {
    return this.seriesDrafts.save(user.id, id, dto);
  }

  /** Abandonner le brouillon (épisodes brouillons supprimés, série vide créée pour l'envoi aussi). */
  @Delete('series/:id/draft')
  discardSeriesDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.seriesDrafts.discard(user.id, id);
  }

  /**
   * Envoi final, en une transaction : tous les épisodes publiés ou programmés (dates
   * enregistrées), ou en attente de validation si l'église mère l'exige.
   */
  @Post('series/:id/draft/publish')
  @HttpCode(200)
  publishSeriesDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishSeriesDraftDto,
  ) {
    return this.seriesDrafts.publish(user.id, id, dto);
  }

  // ── Enseignements ───────────────────────────

  @Get('branches/:branchId/teachings')
  listForBranch(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Query() query: BranchTeachingsQueryDto,
  ) {
    return this.teachings.listForBranch(user.id, branchId, query);
  }

  /**
   * Enseignements de toutes les branches accessibles de l'organisation.
   * Filtres : status, scheduled, search, branchId (+ includeDescendants), seriesId, noSeries,
   * themeId, preacherId, kind (AUDIO, VIDEO, NONE) ; tri : sort + order ; réponse avec `counts`.
   */
  @Get('organizations/:orgId/teachings')
  listForOrganization(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: OrganizationTeachingsQueryDto,
  ) {
    return this.teachings.listForOrganization(user.id, orgId, query);
  }

  /** Créer un brouillon (prédicateur ou responsable de la branche). */
  @Post('branches/:branchId/teachings')
  create(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateTeachingDto,
  ) {
    return this.teachings.create(user.id, branchId, dto);
  }

  /** Mes messages seuls en cours de préparation (brouillons créés par moi, 5 plus récents). */
  @Get('organizations/:orgId/teaching-drafts')
  listMyDrafts(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.teachings.listMyDrafts(user.id, orgId);
  }

  /** Enseignements en attente de validation (administrateur de l'organisation). */
  @Get('organizations/:orgId/teachings/pending')
  listPending(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.teachings.listPendingForOrganization(user.id, orgId);
  }

  /** Détail, avec statistiques d'écoute. */
  @Get('teachings/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.teachings.findOne(user.id, id);
  }

  @Patch('teachings/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTeachingDto,
  ) {
    return this.teachings.update(user.id, id, dto);
  }

  /** Publier (ou soumettre à validation si l'église mère l'exige). */
  @Post('teachings/:id/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishTeachingDto,
  ) {
    return this.teachings.publish(user.id, id, dto);
  }

  @Post('teachings/:id/approve')
  @HttpCode(200)
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.teachings.approve(user.id, id);
  }

  @Post('teachings/:id/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectTeachingDto,
  ) {
    return this.teachings.reject(user.id, id, dto);
  }

  @Post('teachings/:id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.teachings.archive(user.id, id);
  }
}

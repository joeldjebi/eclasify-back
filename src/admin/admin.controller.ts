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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { MEDIA_RULES } from '../media/media-rules';
import { PublicOrganizationQueryDto } from '../teachings/dto/teachings-query.dto';
import { AdminAuditLogsService } from './admin-audit-logs.service';
import { AdminOrganizationInsightsService } from './admin-organization-insights.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminTeachingsService } from './admin-teachings.service';
import { RejectFilmDto } from '../teachings/dto/teaching.dto';
import { AdminUsersService } from './admin-users.service';
import { AdminFinanceReportService } from './admin-finance-report.service';
import { AdminTransactionsService } from './admin-transactions.service';
import { AdminWithdrawalsService } from './admin-withdrawals.service';
import {
  AdminFinanceReportQueryDto,
  AdminTransactionListQueryDto,
  AdminTransactionStatsQueryDto,
} from './dto/finance.dto';
import {
  AdminWithdrawalListQueryDto,
  WithdrawalPayDto,
  WithdrawalReasonDto,
} from './dto/withdrawals.dto';
import {
  AdminAuditLogsQueryDto,
  AdminOrgPaymentsQueryDto,
  AdminOrgPreachersQueryDto,
  AdminOrgSeriesQueryDto,
  AdminOrgTeamQueryDto,
  AdminStatsQueryDto,
  AdminTeachingsQueryDto,
  AdminUsersQueryDto,
  CollectionItemsDto,
  CreateCollectionDto,
  ModerateTeachingDto,
  ReorderCollectionsDto,
  SetFeaturedDto,
  SetSuperAdminDto,
  SetUserStatusDto,
  UpdateCollectionDto,
} from './dto/admin.dto';
import { CommunicationsService } from './communications.service';
import {
  AudienceRequestDto,
  CampaignRecipientsQueryDto,
  CreateCampaignDto,
  PreviewDto,
  TestSendDto,
} from './dto/communications.dto';
import { PushCampaignsService } from './push-campaigns.service';
import { PushCompanionStatsService } from '../push/push-companion-stats.service';
import { CompanionStatsQueryDto } from '../push/push.dto';
import {
  CreatePushCampaignDto,
  PushAudienceRequestDto,
  PushCampaignListQueryDto,
  PushCampaignQueryDto,
  PushMessageDto,
} from './dto/push.dto';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { FeaturedService } from './featured.service';

/** Super Admin : tableau de bord global. */
@ApiTags('Super Admin — Tableau de bord')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/stats')
export class AdminStatsController {
  constructor(private readonly stats: AdminStatsService) {}

  /**
   * Chiffres de la plateforme (`totals`), de la période (`period`, days = 7 | 30 | 90),
   * évolution par jour (`series`), meilleurs ministères et enseignements, pays, villes,
   * éléments en attente (`pending`).
   */
  @Get()
  get(@Query() query: AdminStatsQueryDto) {
    return this.stats.stats(query.days);
  }

  /** Éléments en attente seulement (pastilles du menu). */
  @Get('pending')
  pending() {
    return this.stats.pending();
  }
}

/** Super Admin : comptes utilisateurs. */
@ApiTags('Super Admin — Utilisateurs')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  /** Recherche (nom, téléphone, e-mail), filtres role, status, country ; tri sort + order. */
  @Get()
  list(@Query() query: AdminUsersQueryDto) {
    return this.users.list(query);
  }

  /** Profil, rôles par ministère et branche, compteurs, dernière activité, sessions ouvertes. */
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.findOne(id);
  }

  /** Suspendre (motif obligatoire, sessions fermées) ou réactiver. */
  @Patch(':id/status')
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetUserStatusDto,
  ) {
    return this.users.setStatus(user.id, id, dto);
  }

  /** Déconnecter de tous les appareils (sessions fermées). */
  @Post(':id/logout-all')
  @HttpCode(200)
  logoutAll(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.users.logoutAll(user.id, id);
  }

  /** Donner ou retirer l'accès Super Admin (jamais à soi-même, jamais le dernier). */
  @Patch(':id/super-admin')
  setSuperAdmin(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetSuperAdminDto,
  ) {
    return this.users.setSuperAdmin(user.id, id, dto);
  }
}

/** Super Admin : toutes les prédications et leur modération. */
@ApiTags('Super Admin — Prédications')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/teachings')
export class AdminTeachingsController {
  constructor(private readonly teachings: AdminTeachingsService) {}

  /** Tous statuts, tous ministères ; filtres search, status, organizationId, preacherId, theme, kind, featured, hidden. */
  @Get()
  list(@Query() query: AdminTeachingsQueryDto) {
    return this.teachings.list(query);
  }

  /** Détail : aperçu (liens de lecture), statistiques, visibilité, mise en avant. */
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.teachings.findOne(id);
  }

  /** Masquer (motif obligatoire) ou rétablir dans l'app. */
  @Patch(':id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateTeachingDto,
  ) {
    return this.teachings.moderate(user.id, id, dto);
  }

  /** Valider le premier film du ministère (ses films en attente deviennent visibles). */
  @Post(':id/film-review/approve')
  @HttpCode(200)
  approveFilm(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.teachings.approveFilm(user.id, id);
  }

  /** Refuser un film (motif transmis au ministère) : il revient en brouillon. */
  @Post(':id/film-review/reject')
  @HttpCode(200)
  rejectFilm(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectFilmDto,
  ) {
    return this.teachings.rejectFilm(user.id, id, dto.note);
  }
}

/** Super Admin : mise en avant éditoriale (« À la une » et sélections). */
@ApiTags('Super Admin — Mise en avant')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin')
export class AdminFeaturedController {
  constructor(private readonly featured: FeaturedService) {}

  /** « À la une » et sélections, avec l'état de visibilité de chaque enseignement. */
  @Get('featured')
  get() {
    return this.featured.getAdmin();
  }

  /** Choisir les enseignements « À la une » (liste vide : choix automatique de l'app). */
  @Put('featured')
  setHero(@CurrentUser() user: AuthUser, @Body() dto: SetFeaturedDto) {
    return this.featured.setHero(user.id, dto);
  }

  @Get('collections')
  async listCollections() {
    return (await this.featured.getAdmin()).collections;
  }

  @Post('collections')
  createCollection(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCollectionDto,
  ) {
    return this.featured.createCollection(user.id, dto);
  }

  /** Nouvel ordre d'affichage des sélections. */
  @Put('collections/order')
  reorder(@CurrentUser() user: AuthUser, @Body() dto: ReorderCollectionsDto) {
    return this.featured.reorderCollections(user.id, dto.ids);
  }

  @Get('collections/:id')
  findCollection(@Param('id', ParseUUIDPipe) id: string) {
    return this.featured.findCollection(id);
  }

  @Patch('collections/:id')
  updateCollection(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCollectionDto,
  ) {
    return this.featured.updateCollection(user.id, id, dto);
  }

  /** Enseignements de la sélection, dans l'ordre d'affichage. */
  @Put('collections/:id/items')
  setItems(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CollectionItemsDto,
  ) {
    return this.featured.setCollectionItems(user.id, id, dto.teachingIds);
  }

  @Delete('collections/:id')
  @HttpCode(204)
  async deleteCollection(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.featured.deleteCollection(user.id, id);
  }

  /** Image de couverture (multipart : champ `file`, JPEG/PNG/WebP, 5 Mo max). */
  @Post('collections/:id/cover')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MEDIA_RULES.IMAGE.maxBytes, files: 1 },
    }),
  )
  setCover(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.featured.setCover(user.id, id, file);
  }

  @Delete('collections/:id/cover')
  removeCover(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.featured.removeCover(user.id, id);
  }
}

/** Super Admin : journal d'activité global. */
@ApiTags('Super Admin — Journal d’activité')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/audit-logs')
export class AdminAuditLogsController {
  constructor(private readonly logs: AdminAuditLogsService) {}

  /** Filtres actor, action (préfixe), entityType, entityId, organizationId, from, to. */
  @Get()
  list(@Query() query: AdminAuditLogsQueryDto) {
    return this.logs.list(query);
  }
}

/**
 * Super Admin : fiche complète d'un ministère (en plus de GET /admin/organizations/:id).
 * Indicateurs hors équipe de l'église ; listes paginées (page, limit).
 */
@ApiTags('Super Admin — Organisations')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/organizations/:id')
export class AdminOrganizationInsightsController {
  constructor(private readonly insights: AdminOrganizationInsightsService) {}

  /**
   * Indicateurs clés (depuis toujours et 30 derniers jours), enseignements par statut,
   * structure (branches, équipe, abonnés), semences, modération, évolution par jour (30 j),
   * meilleurs enseignements et dernières publications.
   */
  @Get('overview')
  overview(@Param('id', ParseUUIDPipe) id: string) {
    return this.insights.overview(id);
  }

  /** Branches (église mère d'abord) : responsables, enseignements, membres, abonnés, écoutes, semences. */
  @Get('branches')
  branches(@Param('id', ParseUUIDPipe) id: string) {
    return this.insights.branches(id);
  }

  /** Équipe : membres et leurs rôles par branche ; filtres search, role. */
  @Get('team')
  team(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminOrgTeamQueryDto,
  ) {
    return this.insights.team(id, query);
  }

  /** Pasteurs : enseignements, écoutes qualifiées, abonnés ; filtre search. */
  @Get('preachers')
  preachers(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminOrgPreachersQueryDto,
  ) {
    return this.insights.preachers(id, query);
  }

  /** Séries et podcasts : épisodes, publiés, écoutes ; filtres search, type. */
  @Get('series')
  series(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminOrgSeriesQueryDto,
  ) {
    return this.insights.series(id, query);
  }

  /** Semences et finances : synthèse, portefeuilles, retraits, paiements (type SEED par défaut, status). */
  @Get('finances')
  finances(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AdminOrgPaymentsQueryDto,
  ) {
    return this.insights.finances(id, query);
  }
}

/** App mobile : mise en avant éditoriale de l'accueil. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog')
export class CatalogFeaturedController {
  constructor(private readonly featured: FeaturedService) {}

  /**
   * `{ hero, heroes, collections }` : `hero` = enseignement « À la une » choisi par l'équipe
   * Eclesify (null : garder le choix automatique), `collections` = sélections en cours avec
   * leurs enseignements (même format que le catalogue).
   */
  @Get('featured')
  get(
    @Query() query: PublicOrganizationQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.featured.publicFeatured(user?.id, query.seed);
  }
}

/**
 * Super Admin : e-mails d'information aux administrateurs des ministères. L'envoi passe par
 * une file à débit limité (MAIL_CAMPAIGN_INTERVAL_MS) : la requête ne bloque jamais.
 */
@ApiTags('Super Admin — Communications')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/communications')
export class AdminCommunicationsController {
  constructor(private readonly communications: CommunicationsService) {}

  /** Nombre réel de destinataires (administrateurs avec e-mail vérifié, dédoublonnés) et quelques exemples. */
  @Post('audience')
  @HttpCode(200)
  audience(@Body() dto: AudienceRequestDto) {
    return this.communications.audienceSummary(dto.audience);
  }

  /** Aperçu dans le gabarit Eclesify : `{ subject, html, text }` (Markdown converti en HTML sûr). */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: PreviewDto) {
    return this.communications.preview(dto);
  }

  /** Envoie l'e-mail uniquement à l'adresse du Super Admin connecté. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('test')
  @HttpCode(200)
  test(@CurrentUser() user: AuthUser, @Body() dto: TestSendDto) {
    return this.communications.sendTest(user.id, dto);
  }

  /** Crée la campagne et met les envois en file ; renvoie la campagne (statut QUEUED). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCampaignDto) {
    return this.communications.create(user.id, dto);
  }

  /** Historique des campagnes (date, auteur, sujet, filtres, envois réussis et en échec). */
  @Get()
  list(@Query() query: PaginationQueryDto) {
    return this.communications.list(query);
  }

  /** Détail d'une campagne et état de chaque destinataire (filtre `status`). */
  @Get(':id')
  detail(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CampaignRecipientsQueryDto,
  ) {
    return this.communications.detail(id, query);
  }
}

/** Super Admin : notifications push aux fidèles (Firebase Cloud Messaging). */
@ApiTags('Super Admin — Notifications push')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/push')
export class AdminPushController {
  constructor(
    private readonly push: PushCampaignsService,
    private readonly companionStatsService: PushCompanionStatsService,
  ) {}

  /** Fonction disponible ? `{ available, driver }` (available=false : identifiants Firebase manquants). */
  @Get('status')
  status() {
    return this.push.status();
  }

  /** Suggestions automatiques (accompagnement) : envois et ouvertures par type, serveur et app. */
  @Get('companion-stats')
  companionStats(@Query() q: CompanionStatsQueryDto) {
    return this.companionStatsService.summary(q.days ?? 30);
  }

  /** Villes des églises, pour le choix de l'audience. */
  @Get('cities')
  cities() {
    return this.push.cities();
  }

  /** Nombre de fidèles et d'appareils touchés, répartition par plateforme, quelques exemples. */
  @Post('audience')
  @HttpCode(200)
  audience(@Body() dto: PushAudienceRequestDto) {
    return this.push.audienceSummary(dto.audience, dto.lang);
  }

  /** Envoie la notification uniquement aux appareils du Super Admin connecté. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('test')
  @HttpCode(200)
  test(@CurrentUser() user: AuthUser, @Body() dto: PushMessageDto) {
    return this.push.sendTest(user.id, dto);
  }

  /** Crée la campagne (immédiate ou programmée) ; l'envoi se fait en arrière-plan. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('campaigns')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePushCampaignDto) {
    return this.push.create(user.id, dto);
  }

  @Get('campaigns')
  list(@Query() query: PushCampaignListQueryDto) {
    return this.push.list(query);
  }

  @Get('campaigns/:id')
  detail(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PushCampaignQueryDto,
  ) {
    return this.push.detail(id, query);
  }

  /** Annule une campagne programmée, avant son départ. */
  @Post('campaigns/:id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.push.cancel(user.id, id);
  }
}

/** Super Admin : demandes de retrait des ministères (versement manuel, marqué « payé » avec la référence). */
@ApiTags('Super Admin — Retraits')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/withdrawals')
export class AdminWithdrawalsController {
  constructor(private readonly withdrawals: AdminWithdrawalsService) {}

  /** Tous ministères : filtres status, organizationId, country, from, to, q ; tri (en attente d'abord par défaut). */
  @Get()
  list(@Query() query: AdminWithdrawalListQueryDto) {
    return this.withdrawals.list(query);
  }

  /** Nombre de demandes à traiter (à examiner ou à payer). */
  @Get('pending-count')
  pendingCount() {
    return this.withdrawals.pendingCount();
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.withdrawals.detail(id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.withdrawals.approve(user.id, id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawalReasonDto,
  ) {
    return this.withdrawals.reject(user.id, id, dto.reason);
  }

  @Post(':id/pay')
  @HttpCode(200)
  pay(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawalPayDto,
  ) {
    return this.withdrawals.pay(user.id, id, dto.providerReference);
  }

  @Post(':id/fail')
  @HttpCode(200)
  fail(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawalReasonDto,
  ) {
    return this.withdrawals.fail(user.id, id, dto.reason);
  }
}

/** Super Admin : transactions (semences, achats, billets) de tous les ministères. */
@ApiTags('Super Admin — Transactions')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/transactions')
export class AdminTransactionsController {
  constructor(private readonly transactions: AdminTransactionsService) {}

  /** Liste paginée : filtres type, status, organizationId, country, method, from, to, q ; tri sort/order. */
  @Get()
  list(@Query() query: AdminTransactionListQueryDto) {
    return this.transactions.list(query);
  }

  /** Statistiques de la période filtrée (mêmes filtres, sauf status) : par type, statut, jour/semaine/mois, tops. */
  @Get('stats')
  stats(@Query() query: AdminTransactionStatsQueryDto) {
    return this.transactions.stats(query);
  }

  /** Détail complet d'un paiement (sans donnée de carte). */
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.transactions.detail(id);
  }
}

/** Super Admin : bilan financier de la plateforme (par devise). */
@ApiTags('Super Admin — Bilan financier')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/finance')
export class AdminFinanceController {
  constructor(private readonly report: AdminFinanceReportService) {}

  /** Entrées, répartition, sorties, soldes et écart de contrôle ; from/to (jours inclus), compare, currency. */
  @Get('report')
  getReport(@Query() query: AdminFinanceReportQueryDto) {
    return this.report.report(query);
  }
}

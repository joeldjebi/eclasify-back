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
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { AppLanguage } from '../common/i18n/language';
import { Lang } from '../common/i18n/request-language';
import {
  AdminWallQueryDto,
  AdminWallVisibilityDto,
  CreatePrayerRequestDto,
  ModerateWallPostDto,
  OrgWallQueryDto,
  PrayerAssignDto,
  PrayerCursorDto,
  PrayerListQueryDto,
  PrayerLogQueryDto,
  PrayerNotificationsDto,
  PrayerNoteDto,
  PrayerReportDto,
  WallListQueryDto,
} from './dto/prayer.dto';
import { MarkAnsweredDto } from './testimony/prayer-testimony.dto';
import { PrayerAdminService } from './prayer-admin.service';
import { PrayerInboxService } from './prayer-inbox.service';
import { PrayerRequestsService } from './prayer-requests.service';
import { PrayerWallService } from './prayer-wall.service';

/** Fidèle : envoyer une demande de prière privée et suivre « Mes demandes ». */
@ApiTags('Prière — fidèle')
@ApiBearerAuth()
@Controller('me/prayer-requests')
export class MyPrayerRequestsController {
  constructor(private readonly requests: PrayerRequestsService) {}

  /** Églises vérifiées que le fidèle suit (destinataires proposés) : `{ items }`. */
  @Get('churches')
  churches(@CurrentUser() user: AuthUser) {
    return this.requests.churches(user);
  }

  /** Envoyer une demande. Limite : 3 par 24 h (429). Voir docs/prayer-api.md. */
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePrayerRequestDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.requests.create(user, dto, lang);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: PrayerCursorDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.requests.listMine(user, query, lang);
  }

  /** Historique des prières pour cette demande : `{ items, nextBefore }`. */
  @Get(':id/prayer-log')
  prayerLog(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PrayerLogQueryDto,
  ) {
    return this.requests.prayerLog(user, id, query);
  }

  /** Recevoir (ou non) un push à chaque prière pointée. */
  @Patch(':id/notifications')
  notifications(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrayerNotificationsDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.requests.setNotifications(user, id, dto, lang);
  }

  /** `{ blockedUntil, remainingToday }` : désactiver le formulaire à l'avance. */
  @Get('eligibility')
  eligibility(@CurrentUser() user: AuthUser) {
    return this.requests.eligibility(user);
  }

  @Get(':id')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.requests.getMine(user, id, lang);
  }

  /** Marquer la prière comme exaucée (ANSWERED) ; `{ testimony }` facultatif : témoignage d'exaucement. */
  @Post(':id/answered')
  @HttpCode(200)
  answered(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
    @Body() dto: MarkAnsweredDto,
  ) {
    return this.requests.markAnswered(user, id, lang, dto?.testimony);
  }

  /** Clore la demande (CLOSED). */
  @Post(':id/close')
  @HttpCode(200)
  close(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.requests.close(user, id, lang);
  }

  /**
   * Supprimer réellement la demande, à tout moment. Des intercesseurs engagés : 409 sans
   * `?confirm=true` ; la suppression confirmée entraîne la sanction réglée par pays.
   */
  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('confirm') confirm?: string,
  ) {
    return this.requests.remove(user, id, confirm === 'true');
  }
}

/** Back-office de l'église : boîte « Prières » (lecture par rôle, journalisée). */
@ApiTags('Prière — église')
@ApiBearerAuth()
@Controller()
export class PrayerInboxController {
  constructor(
    private readonly inbox: PrayerInboxService,
    private readonly wall: PrayerWallService,
  ) {}

  @Get('organizations/:orgId/prayer-requests')
  list(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: PrayerListQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.list(user, orgId, query, lang);
  }

  /** `{ new, weekReceived, weekPrayed }` : menu et tableau de bord. */
  @Get('organizations/:orgId/prayer-requests/summary')
  summary(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.inbox.summary(user, orgId);
  }

  /** Membres à qui confier une demande (pasteur et administrateurs). */
  @Get('organizations/:orgId/prayer-team')
  team(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.inbox.team(user, orgId);
  }

  /** Publications du mur de l'église à valider : `{ items, nextCursor, counts }`. */
  @Get('organizations/:orgId/prayer-wall')
  wallList(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: OrgWallQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.wall.listForOrganization(user, orgId, query, lang);
  }

  @Get('organizations/:orgId/prayer-wall/pending-count')
  wallPending(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.wall.pendingCount(user, orgId);
  }

  /** Approuver ou refuser une publication du mur. */
  @Patch('prayer-wall/:id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateWallPostDto,
  ) {
    return this.wall.moderate(user, id, dto);
  }

  /** Détail d'une demande (lecture inscrite au journal d'audit). */
  @Get('prayer-requests/:id')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.get(user, id, lang);
  }

  /** « Nous avons prié » : incrémente le compteur et notifie le fidèle. */
  @Post('prayer-requests/:id/prayed')
  @HttpCode(200)
  prayed(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.prayed(user, id, lang);
  }

  @Patch('prayer-requests/:id/note')
  note(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrayerNoteDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.setNote(user, id, dto, lang);
  }

  @Patch('prayer-requests/:id/assign')
  assign(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrayerAssignDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.assign(user, id, dto, lang);
  }

  @Post('prayer-requests/:id/report')
  @HttpCode(200)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrayerReportDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.report(user, id, dto, lang);
  }

  @Post('prayer-requests/:id/close')
  @HttpCode(200)
  close(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.inbox.close(user, id, lang);
  }
}

/** Mur de prière : lecture publique ; « Je prie » et signalements pour les fidèles connectés. */
@ApiTags('Prière — mur')
@ApiBearerAuth()
@Controller('prayer-wall')
export class PrayerWallController {
  constructor(private readonly wall: PrayerWallService) {}

  /** `{ items, nextCursor }`, du plus récent au plus ancien ; `?organizationId=` filtre une église. */
  @Public()
  @Get()
  list(
    @Query() query: WallListQueryDto,
    @CurrentUser() user: AuthUser | undefined,
    @Lang() lang: AppLanguage,
  ) {
    return this.wall.list(query, user, lang);
  }

  /** Mes publications, tous statuts. */
  @Get('mine')
  mine(
    @CurrentUser() user: AuthUser,
    @Query() query: PrayerCursorDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.wall.listMine(user, query, lang);
  }

  @Post(':id/pray')
  @HttpCode(200)
  pray(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.wall.pray(user, id);
  }

  @Post(':id/report')
  @HttpCode(200)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrayerReportDto,
  ) {
    return this.wall.report(user, id, dto);
  }

  /** Retirer sa propre publication. */
  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.wall.remove(user, id);
  }
}

/** Super Admin : statistiques globales et file de modération du mur (texte public uniquement). */
@ApiTags('Super Admin — Prière')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin')
export class AdminPrayerController {
  constructor(
    private readonly stats: PrayerAdminService,
    private readonly wall: PrayerWallService,
  ) {}

  /** Sanctions en cours (suppression d'un sujet porté) : `{ items, total, page, limit }`. */
  @Get('prayer/penalties')
  penalties(@Query() query: AdminWallQueryDto) {
    return this.stats.penalties(query.page, query.limit);
  }

  @Get('prayer/stats')
  getStats() {
    return this.stats.stats();
  }

  /** Publications sans église à valider (texte public uniquement) : `{ items, nextCursor, total }`. */
  @Get('prayer-wall/pending')
  wallPendingIntercessors(@Query() query: PrayerCursorDto) {
    return this.wall.adminPending(query);
  }

  /** Approuver ou refuser une publication sans église : `{ id, status }`. */
  @Patch('prayer-wall/:id/moderation')
  wallModerate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateWallPostDto,
  ) {
    return this.wall.adminModerate(user, id, dto);
  }

  @Get('prayer-wall')
  list(@Query() query: AdminWallQueryDto) {
    return this.wall.adminList(query);
  }

  @Patch('prayer-wall/:id/visibility')
  setVisibility(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminWallVisibilityDto,
  ) {
    return this.wall.adminSetVisibility(user, id, dto);
  }
}

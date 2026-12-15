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
import {
  AdminTestimoniesQueryDto,
  AdminTestimonyVisibilityDto,
  CursorQueryDto,
  FeaturedQueryDto,
  ImpactDto,
  ModerateTestimonyDto,
  OrgTestimoniesQueryDto,
  ReportTestimonyDto,
} from './dto/testimonies.dto';
import { ImpactService } from './impact.service';
import { TestimoniesService } from './testimonies.service';
import { impactReasons } from './testimony-rules';
import { TestimonyModerationService } from './testimony-moderation.service';

/** « Ce message m'a aidé », témoignages publiés et « Pour ce que vous vivez » (app et site). */
@ApiTags("Ce message m'a aidé et témoignages")
@ApiBearerAuth()
@Controller()
export class TestimoniesController {
  constructor(
    private readonly impact: ImpactService,
    private readonly testimonies: TestimoniesService,
    private readonly moderation: TestimonyModerationService,
  ) {}

  /**
   * Dire qu'un message a aidé : `{ reasons (1 à 3), testimony?, anonymous? }` →
   * `{ helped, helpedCount, testimony: { id, status } | null }`. Une réaction par personne
   * (mise à jour si renvoyée) ; un texte modifié repasse en relecture (PENDING).
   * Limites : 10 réactions par minute, 5 témoignages par heure (429).
   */
  @Post('teachings/:id/impact')
  @HttpCode(200)
  react(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ImpactDto,
  ) {
    return this.impact.react(user, id, dto);
  }

  /** Retirer sa réaction et son témoignage : `{ helped: false, helpedCount }`. */
  @Delete('teachings/:id/impact')
  unreact(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.impact.remove(user, id);
  }

  /** `{ helpedCount, reasons: { CONSOLED: n, … }, mine }` (connexion facultative). */
  @Public()
  @Get('teachings/:id/impact')
  getImpact(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.impact.get(id, user);
  }

  /** Back-office : « ce message a aidé N personnes », raisons et témoignages par statut. */
  @Get('teachings/:id/impact/stats')
  stats(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.impact.stats(user, id);
  }

  /** Témoignages publiés d'une prédication : `{ items, nextCursor }`. */
  @Public()
  @Get('teachings/:id/testimonies')
  listForTeaching(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CursorQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.testimonies.listForTeaching(id, query, user);
  }

  /** Témoignages récents, au plus 2 par église, ordre renouvelé chaque jour. */
  @Public()
  @Get('testimonies/featured')
  featured(
    @Query() query: FeaturedQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.testimonies.featured(query, user);
  }

  /**
   * Charte affichée avant d'écrire un témoignage, et raisons de « Ce message m'a aidé » :
   * `{ text, reasons: [{ code, label }] }`, dans la langue de la requête (fr par défaut).
   */
  @Public()
  @Get('testimonies/charter')
  charter(@Lang() lang: AppLanguage) {
    return this.testimonies.charter(lang);
  }

  /** Raisons de « Ce message m'a aidé » : `{ items: [{ code, label }] }`, libellés traduits. */
  @Public()
  @Get('testimonies/reasons')
  reasons(@Lang() lang: AppLanguage) {
    return { items: impactReasons(lang) };
  }

  /** Signaler un témoignage publié : `{ reported: true }` (masqué à 3 signalements). */
  @Post('testimonies/:id/report')
  @HttpCode(200)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportTestimonyDto,
  ) {
    return this.testimonies.report(user, id, dto);
  }

  /** Relecture par l'église : approve (publier) ou reject (motif obligatoire). */
  @Patch('testimonies/:id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateTestimonyDto,
  ) {
    return this.moderation.moderate(user, id, dto);
  }

  /** Back-office : témoignages de l'église par statut (`{ items, nextCursor, counts }`). */
  @Get('organizations/:orgId/testimonies')
  listForOrganization(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: OrgTestimoniesQueryDto,
  ) {
    return this.moderation.listForOrganization(user, orgId, query);
  }

  /** Badge de navigation : `{ pending }`. */
  @Get('organizations/:orgId/testimonies/pending-count')
  pendingCount(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.moderation.pendingCount(user, orgId);
  }

  /**
   * « Pour ce que vous vivez » : `{ items: [{ slug, label, shortLabel, icon, themeSlug,
   * themeName, teachingCount }] }`. `?nonEmpty=true` : seulement les besoins dont le thème
   * a au moins un enseignement visible (onglets de l'accueil). Libellés et nom du thème
   * dans la langue de la requête (`?lang`, Accept-Language…).
   */
  @Public()
  @Get('catalog/needs')
  needs(@Query() query: NonEmptyQueryDto, @Lang() lang: AppLanguage) {
    return this.testimonies.needs(query.nonEmpty === true, lang);
  }
}

/** Super Admin : témoignages de tous les ministères. */
@ApiTags('Super Admin — Témoignages')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/testimonies')
export class AdminTestimoniesController {
  constructor(private readonly moderation: TestimonyModerationService) {}

  /** Filtres organizationId, status, hidden, search ; `{ items, total, page, limit, counts }`. */
  @Get()
  list(@Query() query: AdminTestimoniesQueryDto) {
    return this.moderation.listAll(query);
  }

  /** Masquer (motif obligatoire) ou réafficher. */
  @Patch(':id/visibility')
  setVisibility(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminTestimonyVisibilityDto,
  ) {
    return this.moderation.setVisibility(user, id, dto);
  }
}

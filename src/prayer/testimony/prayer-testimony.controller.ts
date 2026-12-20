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
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { SuperAdmin } from '../../common/decorators/super-admin.decorator';
import { AppLanguage } from '../../common/i18n/language';
import { Lang } from '../../common/i18n/request-language';
import { IntercessorPublicService } from './intercessor-public.service';
import { PrayerTestimonyAdminService } from './prayer-testimony-admin.service';
import {
  AdminPrayerTestimoniesQueryDto,
  AllPublicTestimoniesQueryDto,
  CreatePrayerTestimonyDto,
  HidePrayerTestimonyDto,
  IntercessorDirectoryQueryDto,
  ModeratePrayerTestimonyDto,
  PublicTestimoniesQueryDto,
  ReportPrayerTestimonyDto,
  UpdatePrayerTestimonyDto,
} from './prayer-testimony.dto';
import { PrayerTestimonyService } from './prayer-testimony.service';

/** Fidèle : témoignage d'exaucement d'une de ses demandes. */
@ApiTags('Prière — témoignage d’exaucement')
@ApiBearerAuth()
@Controller('me/prayer-requests/:id/testimony')
export class MyPrayerTestimonyController {
  constructor(private readonly testimonies: PrayerTestimonyService) {}

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePrayerTestimonyDto,
  ) {
    return this.testimonies.create(user, id, dto);
  }

  @Patch()
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePrayerTestimonyDto,
  ) {
    return this.testimonies.update(user, id, dto);
  }

  @Delete()
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.testimonies.remove(user, id);
  }
}

/** Liste publique des témoignages d'exaucement ; signalement (fidèle connecté). */
@ApiTags('Prière — témoignage d’exaucement')
@ApiBearerAuth()
@Controller('prayer-testimonies')
export class PrayerTestimonyReportController {
  constructor(
    private readonly testimonies: PrayerTestimonyService,
    private readonly publicPages: IntercessorPublicService,
  ) {}

  /** « Voir tout » des prières exaucées : tous les témoignages publiés, paginés. */
  @Public()
  @Get()
  all(@Query() query: AllPublicTestimoniesQueryDto, @Lang() lang: AppLanguage) {
    return this.publicPages.allTestimonies(query, lang);
  }

  @Post(':id/report')
  @HttpCode(200)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportPrayerTestimonyDto,
  ) {
    return this.testimonies.report(user, id, dto);
  }
}

/** Annuaire et page publique des intercesseurs validés. */
@ApiTags('Intercesseurs — public')
@Controller('intercessors')
export class PublicIntercessorsController {
  constructor(private readonly publicPages: IntercessorPublicService) {}

  @Public()
  @Get()
  directory(@Query() query: IntercessorDirectoryQueryDto) {
    return this.publicPages.directory(query);
  }

  /** Bloc « Prière » de l'accueil de l'app (déclaré avant `:id`). */
  @Public()
  @Get('highlights')
  highlights(@Lang() lang: AppLanguage) {
    return this.publicPages.highlights(lang);
  }

  @Public()
  @Get(':id')
  page(@Param('id', ParseUUIDPipe) id: string, @Lang() lang: AppLanguage) {
    return this.publicPages.page(id, lang);
  }

  @Public()
  @Get(':id/testimonies')
  testimonies(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PublicTestimoniesQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.publicPages.testimoniesOf(id, query, lang);
  }
}

/** Super Admin : modération des témoignages d'exaucement consentis. */
@ApiTags('Super Admin — Témoignages d’exaucement')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/prayer-testimonies')
export class AdminPrayerTestimoniesController {
  constructor(private readonly admin: PrayerTestimonyAdminService) {}

  @Get()
  list(@Query() query: AdminPrayerTestimoniesQueryDto) {
    return this.admin.list(query);
  }

  @Patch(':id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModeratePrayerTestimonyDto,
  ) {
    return this.admin.moderate(user.id, id, dto);
  }

  /** Masquer (motif obligatoire) ou rétablir un témoignage approuvé. */
  @Patch(':id/visibility')
  visibility(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HidePrayerTestimonyDto,
  ) {
    return this.admin.setHidden(user.id, id, dto);
  }
}

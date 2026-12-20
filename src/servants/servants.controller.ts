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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { AppLanguage } from '../common/i18n/language';
import { Lang } from '../common/i18n/request-language';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { MEDIA_RULES } from '../media/media-rules';
import { AdminServantsService } from './admin-servants.service';
import {
  AdminServantsQueryDto,
  ApplyServantDto,
  CreateServantTypeDto,
  RejectServantKycDto,
  ReorderServantTypesDto,
  ReportServantDto,
  ServantDirectoryQueryDto,
  ServantTypesQueryDto,
  SetServantStatusDto,
  SubmitServantKycDto,
  UpdateServantDto,
  UpdateServantTypeDto,
} from './dto/servant.dto';
import { ServantProfileService } from './servant-profile.service';
import { ServantPublicService } from './servant-public.service';
import { ServantTypesService } from './servant-types.service';

/** Fidèle : demande et espace « Serviteur de Dieu » (réservé aux personnes sans église). */
@ApiTags('Serviteurs — fidèle')
@ApiBearerAuth()
@Controller('me/servant')
export class MyServantController {
  constructor(private readonly profiles: ServantProfileService) {}

  /** Peut-il demander un profil ? (déjà un profil, ou une église où il dirige ou prêche) */
  @Get('eligibility')
  eligibility(@CurrentUser() user: AuthUser) {
    return this.profiles.eligibility(user);
  }

  /** Demande de profil (statut PENDING, validation par le Super Admin). */
  @Post()
  apply(
    @CurrentUser() user: AuthUser,
    @Body() dto: ApplyServantDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.profiles.apply(user, dto, lang);
  }

  @Get()
  mine(@CurrentUser() user: AuthUser, @Lang() lang: AppLanguage) {
    return this.profiles.getMine(user, lang);
  }

  /** Modifier son profil (nom ou type : repasse en validation). */
  @Patch()
  update(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateServantDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.profiles.update(user, dto, lang);
  }

  /** Après une suspension automatique, une fois sans église : repasse en validation. */
  @Post('reactivation')
  @HttpCode(200)
  reactivation(@CurrentUser() user: AuthUser, @Lang() lang: AppLanguage) {
    return this.profiles.requestReactivation(user, lang);
  }

  @Get('kyc')
  kyc(@CurrentUser() user: AuthUser) {
    return this.profiles.getMyKyc(user);
  }

  /**
   * Vérification d'identité (multipart : `fullName`, `idType` facultatif, `idNumber`, fichier
   * `selfie` JPEG/PNG/WebP 5 Mo max). Inutile si l'identité d'intercesseur est déjà vérifiée.
   */
  @Post('kyc')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fullName', 'idNumber', 'selfie'],
      properties: {
        fullName: { type: 'string' },
        idType: { type: 'string' },
        idNumber: { type: 'string' },
        selfie: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('selfie', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MEDIA_RULES.IMAGE.maxBytes, files: 1 },
    }),
  )
  submitKyc(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitServantKycDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.profiles.submitKyc(user, dto, file);
  }
}

/** Public : types, annuaire et pages des serviteurs validés ; abonnement et signalement (connecté). */
@ApiTags('Serviteurs — public')
@Controller()
export class PublicServantsController {
  constructor(
    private readonly types: ServantTypesService,
    private readonly publicPages: ServantPublicService,
    private readonly profiles: ServantProfileService,
  ) {}

  @Public()
  @Get('servant-types')
  listTypes(@Query() query: ServantTypesQueryDto, @Lang() lang: AppLanguage) {
    return this.types.listPublic(lang, query.nonEmpty === true);
  }

  @Public()
  @Get('servants')
  directory(
    @Query() query: ServantDirectoryQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.publicPages.directory(query, lang);
  }

  /** Par adresse (`prophete-jean-k`) ou identifiant. */
  @Public()
  @Get('servants/:slug')
  page(
    @Param('slug') slug: string,
    @Lang() lang: AppLanguage,
    @CurrentUser() user?: AuthUser,
  ) {
    return this.publicPages.page(slug, lang, user?.id);
  }

  /** Serviteurs que je suis (validés seulement) : même carte que l'annuaire + `followedAt`. */
  @ApiBearerAuth()
  @Get('me/servants/following')
  following(
    @CurrentUser() user: AuthUser,
    @Query() query: PaginationQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.publicPages.following(user.id, query, lang);
  }

  @ApiBearerAuth()
  @Post('servants/:id/follow')
  @HttpCode(200)
  follow(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.profiles.follow(user, id);
  }

  @ApiBearerAuth()
  @Delete('servants/:id/follow')
  unfollow(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.profiles.unfollow(user, id);
  }

  @ApiBearerAuth()
  @Post('servants/:id/report')
  @HttpCode(201)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportServantDto,
  ) {
    return this.profiles.report(user, id, dto);
  }
}

/** Super Admin : types de serviteurs. */
@ApiTags('Super Admin — Types de serviteurs')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/servant-types')
export class AdminServantTypesController {
  constructor(private readonly types: ServantTypesService) {}

  @Get()
  list() {
    return this.types.listAll();
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateServantTypeDto) {
    return this.types.create(dto, user.id);
  }

  /** Déclaré avant `:id`. */
  @Post('reorder')
  @HttpCode(200)
  reorder(@CurrentUser() user: AuthUser, @Body() dto: ReorderServantTypesDto) {
    return this.types.reorder(dto.ids, user.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServantTypeDto,
  ) {
    return this.types.update(id, dto, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.types.remove(id, user.id);
  }
}

/** Super Admin : demandes et profils de serviteurs. */
@ApiTags('Super Admin — Serviteurs')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/servants')
export class AdminServantsController {
  constructor(private readonly admin: AdminServantsService) {}

  @Get()
  list(@Query() query: AdminServantsQueryDto) {
    return this.admin.list(query);
  }

  /** Fiche complète (pièce en clair, selfie par lien court) : lecture auditée. */
  @Get(':id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.admin.findOne(user.id, id);
  }

  @Patch(':id/status')
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetServantStatusDto,
  ) {
    return this.admin.setStatus(user.id, id, dto);
  }

  /** Refuser seulement l'identité (pièce illisible, selfie flou) : le serviteur la renvoie. */
  @Post(':id/kyc/reject')
  @HttpCode(200)
  rejectKyc(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectServantKycDto,
  ) {
    return this.admin.rejectKyc(user.id, id, dto.note);
  }
}

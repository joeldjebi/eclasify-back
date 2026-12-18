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
import { SuperAdmin } from '../../common/decorators/super-admin.decorator';
import { AppLanguage } from '../../common/i18n/language';
import { Lang } from '../../common/i18n/request-language';
import { AdminIntercessorsService } from './admin-intercessors.service';
import {
  AdminIntercessorsQueryDto,
  ApplyIntercessorDto,
  CheckInDto,
  OpenRequestsQueryDto,
  ReportIntercessorDto,
  ScheduleDto,
  SetIntercessorStatusDto,
  UpdateCommitmentDto,
  UpdateIntercessorDto,
} from './dto/intercession.dto';
import { IntercessionService } from './intercession.service';
import { IntercessorProfileService } from './intercessor-profile.service';

/** Fidèle : candidature et profil d'intercesseur. */
@ApiTags('Intercesseurs — fidèle')
@ApiBearerAuth()
@Controller()
export class MyIntercessorController {
  constructor(private readonly profiles: IntercessorProfileService) {}

  /** Postuler (statut PENDING, validation par le Super Admin). */
  @Post('me/intercessor')
  apply(@CurrentUser() user: AuthUser, @Body() dto: ApplyIntercessorDto) {
    return this.profiles.apply(user, dto);
  }

  @Get('me/intercessor')
  mine(@CurrentUser() user: AuthUser) {
    return this.profiles.getMine(user);
  }

  /** Modifier la présentation ou la photo (sans nouvelle validation). */
  @Patch('me/intercessor')
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateIntercessorDto) {
    return this.profiles.update(user, dto);
  }

  /** Signaler un intercesseur (un signalement par fidèle). */
  @Post('intercessors/:id/report')
  @HttpCode(201)
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportIntercessorDto,
  ) {
    return this.profiles.report(user, id, dto);
  }
}

/** Intercesseur validé : sujets ouverts et engagements (403 si le profil n'est pas validé). */
@ApiTags('Intercesseurs — intercession')
@ApiBearerAuth()
@Controller('intercession')
export class IntercessionController {
  constructor(private readonly intercession: IntercessionService) {}

  @Get('requests')
  listOpen(
    @CurrentUser() user: AuthUser,
    @Query() query: OpenRequestsQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.intercession.listOpen(user, query, lang);
  }

  @Get('requests/:id')
  getRequest(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: AppLanguage,
  ) {
    return this.intercession.getRequest(user, id, lang);
  }

  /** « Je vais prier ». */
  @Post('requests/:id/commit')
  commit(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScheduleDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.intercession.commit(user, id, dto, lang);
  }

  @Get('commitments')
  listMine(@CurrentUser() user: AuthUser, @Lang() lang: AppLanguage) {
    return this.intercession.listMine(user, lang);
  }

  @Patch('commitments/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitmentDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.intercession.update(user, id, dto, lang);
  }

  /** Se retirer du sujet. */
  @Delete('commitments/:id')
  withdraw(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.intercession.withdraw(user, id);
  }

  /** « J'ai prié » : un pointage par créneau (`time` facultatif). */
  @Post('commitments/:id/check-in')
  @HttpCode(200)
  checkIn(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CheckInDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.intercession.checkIn(user, id, dto, lang);
  }
}

/** Super Admin : validation des intercesseurs et signalements (jamais le texte des demandes). */
@ApiTags('Super Admin — Intercesseurs')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/intercessors')
export class AdminIntercessorsController {
  constructor(private readonly admin: AdminIntercessorsService) {}

  @Get()
  list(@Query() query: AdminIntercessorsQueryDto) {
    return this.admin.list(query);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.findOne(id);
  }

  /** Valider, refuser, suspendre ou réactiver (motif obligatoire pour refus et suspension). */
  @Patch(':id/status')
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetIntercessorStatusDto,
  ) {
    return this.admin.setStatus(user.id, id, dto);
  }
}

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
import {
  CreateLiveDto,
  DetectLiveDto,
  ManageLivesQueryDto,
  LiveTrustDto,
  ModerateLiveDto,
  PendingLivesQueryDto,
  ReviewLiveDto,
  PublicLivesQueryDto,
  UpdateLiveDto,
} from './dto/lives.dto';
import { LivesService } from './lives.service';

/** Lives publics (site, app mobile) : sans connexion obligatoire. */
@ApiTags('Lives (public)')
@Public()
@Controller()
export class PublicLivesController {
  constructor(private readonly lives: LivesService) {}

  /** Par défaut : lives en cours puis programmés dans les 7 jours. */
  @Get('lives')
  list(@Query() query: PublicLivesQueryDto) {
    return this.lives.listPublic(query);
  }

  @Get('lives/:id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.lives.findPublic(id);
  }

  /** Lives en cours et à venir d'une église. */
  @Get('organizations/:orgId/lives')
  listForOrganization(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.lives.listForOrganization(orgId);
  }
}

/** Back-office : gestion des lives (administrateur du ministère ou responsable de branche). */
@ApiTags('Lives (back-office)')
@ApiBearerAuth()
@Controller()
export class ManageLivesController {
  constructor(private readonly lives: LivesService) {}

  @Get('organizations/:orgId/live-streams')
  list(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: ManageLivesQueryDto,
  ) {
    return this.lives.listManaged(user.id, orgId, query);
  }

  /** Créer un live : `startNow` (« Maintenant ») ou `scheduledAt`. */
  @Post('organizations/:orgId/live-streams')
  create(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: CreateLiveDto,
  ) {
    return this.lives.create(user.id, orgId, dto);
  }

  /** Reconnaître la plateforme d'un lien collé (aperçu du formulaire). */
  @Post('live-streams/detect')
  @HttpCode(200)
  detect(@Body() dto: DetectLiveDto) {
    return this.lives.detect(dto.url);
  }

  @Get('live-streams/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.lives.findManaged(user.id, id);
  }

  @Patch('live-streams/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLiveDto,
  ) {
    return this.lives.update(user.id, id, dto);
  }

  /** « Passer en direct ». */
  @Post('live-streams/:id/start')
  @HttpCode(200)
  start(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lives.start(user.id, id);
  }

  /** « Terminer ». */
  @Post('live-streams/:id/end')
  @HttpCode(200)
  end(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.lives.end(user.id, id);
  }

  @Delete('live-streams/:id')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.lives.remove(user.id, id);
  }
}

/** Super Admin : suivi et modération des lives. */
@ApiTags('Super Admin — Lives')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin')
export class AdminLivesController {
  constructor(private readonly lives: LivesService) {}

  @Get('organizations/:id/lives')
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ManageLivesQueryDto,
  ) {
    return this.lives.listForAdmin(id, query);
  }

  /** File « Lives à valider » (PENDING par défaut ; `pending` : nombre en attente). */
  @Get('lives/review')
  listReview(@Query() query: PendingLivesQueryDto) {
    return this.lives.listPendingReview(query);
  }

  /** Approuver ou refuser (motif obligatoire) un live d'une église non autorisée. */
  @Patch('lives/:id/review')
  review(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewLiveDto,
  ) {
    return this.lives.review(user.id, id, dto);
  }

  /** « Autoriser les lives sans validation » pour un ministère (audité). */
  @Patch('organizations/:id/live-trust')
  setLiveTrust(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LiveTrustDto,
  ) {
    return this.lives.setLiveTrust(user.id, id, dto.liveTrusted);
  }

  /** Terminer, masquer (motif obligatoire) ou réafficher un live. */
  @Patch('lives/:id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateLiveDto,
  ) {
    return this.lives.moderate(user.id, id, dto);
  }
}

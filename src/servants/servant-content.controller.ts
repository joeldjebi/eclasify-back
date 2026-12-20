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
import { MAX_UPLOAD_BYTES } from '../media/media-rules';
import {
  CreateServantSeriesDto,
  CreateServantTeachingDto,
  PublishServantSeriesDto,
  ReorderServantEpisodesDto,
  ServantSeriesQueryDto,
  ServantTeachingsQueryDto,
  UpdateServantSeriesDto,
  UpdateServantTeachingDto,
  UploadServantMediaDto,
} from './dto/servant-content.dto';
import { ServantContentService } from './servant-content.service';

/**
 * « Mon espace » du serviteur de Dieu : publier ses enseignements, séries et podcasts depuis l'app.
 * Le serviteur n'a aucun rôle d'église : ces routes retrouvent sa chaîne par son profil.
 */
@ApiTags('Serviteurs — publication')
@ApiBearerAuth()
@Controller('me/servant')
export class MyServantContentController {
  constructor(private readonly content: ServantContentService) {}

  /** Peut-il publier ? limites d'envoi et statistiques de sa chaîne. */
  @Get('channel')
  channel(@CurrentUser() user: AuthUser) {
    return this.content.channel(user.id);
  }

  /**
   * Envoyer un fichier (multipart : `file` et `kind` = AUDIO | VIDEO | IMAGE). La durée est
   * contrôlée avant stockage (limites du pays) ; la conversion se fait en arrière-plan.
   */
  @Post('media')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind', 'file'],
      properties: {
        kind: { type: 'string', enum: ['AUDIO', 'VIDEO', 'IMAGE'] },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    }),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @Body() dto: UploadServantMediaDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.content.uploadMedia(user.id, dto.kind, file);
  }

  /** État du traitement d'un fichier envoyé (PROCESSING, READY, FAILED). */
  @Get('media/:id')
  media(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.content.getMedia(user.id, id);
  }

  @Get('teachings')
  listTeachings(
    @CurrentUser() user: AuthUser,
    @Query() query: ServantTeachingsQueryDto,
  ) {
    return this.content.listTeachings(user.id, query);
  }

  @Get('teachings/:id')
  teaching(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.content.getTeaching(user.id, id);
  }

  /** Brouillon ou publication (`publish`), avec série existante ou créée à la volée. */
  @Post('teachings')
  createTeaching(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateServantTeachingDto,
  ) {
    return this.content.createTeaching(user.id, dto);
  }

  @Patch('teachings/:id')
  updateTeaching(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServantTeachingDto,
  ) {
    return this.content.updateTeaching(user.id, id, dto);
  }

  @Post('teachings/:id/publish')
  @HttpCode(200)
  publishTeaching(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.content.publishTeaching(user.id, id);
  }

  @Post('teachings/:id/archive')
  @HttpCode(200)
  archiveTeaching(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.content.archiveTeaching(user.id, id);
  }

  /** Brouillons seulement. */
  @Delete('teachings/:id')
  @HttpCode(204)
  async removeTeaching(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.content.removeTeaching(user.id, id);
  }

  @Get('series')
  listSeries(
    @CurrentUser() user: AuthUser,
    @Query() query: ServantSeriesQueryDto,
  ) {
    return this.content.listSeries(user.id, query);
  }

  @Post('series')
  createSeries(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateServantSeriesDto,
  ) {
    return this.content.createSeries(user.id, dto);
  }

  @Patch('series/:id')
  updateSeries(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServantSeriesDto,
  ) {
    return this.content.updateSeries(user.id, id, dto);
  }

  /** Nouvel ordre des épisodes (tous les enseignements de la série, du 1er au dernier). */
  @Patch('series/:id/episodes')
  reorderEpisodes(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderServantEpisodesDto,
  ) {
    return this.content.reorderEpisodes(user.id, id, dto);
  }

  /** Publier d'un coup les brouillons de la série (tous, ou ceux de `teachingIds`). */
  @Post('series/:id/publish')
  @HttpCode(200)
  publishSeries(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PublishServantSeriesDto,
  ) {
    return this.content.publishSeries(user.id, id, dto);
  }

  /** Série ou podcast sans aucun enseignement seulement. */
  @Delete('series/:id')
  @HttpCode(204)
  async removeSeries(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.content.removeSeries(user.id, id);
  }
}

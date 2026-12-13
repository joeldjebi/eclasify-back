import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { HistoryQueryDto, SaveProgressDto } from './dto/progress.dto';
import { PlaybackService } from './playback.service';

/** Reprise de lecture et historique d'écoute du fidèle connecté (app mobile). */
@ApiTags('Mon écoute (app mobile)')
@ApiBearerAuth()
@Controller('me')
export class PlaybackController {
  constructor(private readonly playback: PlaybackService) {}

  /** Enregistrer la position d'écoute d'un enseignement (la plus récente l'emporte). */
  @Put('progress/:teachingId')
  saveProgress(
    @CurrentUser() user: AuthUser,
    @Param('teachingId', ParseUUIDPipe) teachingId: string,
    @Body() dto: SaveProgressDto,
  ) {
    return this.playback.saveProgress(user.id, teachingId, dto);
  }

  /** Enseignements écoutés, du plus récent au plus ancien, avec leur avancement. */
  @Get('history')
  history(@CurrentUser() user: AuthUser, @Query() query: HistoryQueryDto) {
    return this.playback.history(user.id, query);
  }

  /** Retirer un enseignement de l'historique. */
  @Delete('history/:teachingId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('teachingId', ParseUUIDPipe) teachingId: string,
  ) {
    await this.playback.remove(user.id, teachingId);
  }

  /** Effacer tout l'historique. */
  @Delete('history')
  @HttpCode(204)
  async clear(@CurrentUser() user: AuthUser) {
    await this.playback.clear(user.id);
  }
}

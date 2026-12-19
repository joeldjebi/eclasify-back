import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { GenerateSubtitlesDto, UpdateSubtitlesDto } from './dto/subtitles.dto';
import { parseLanguage, SubtitlesService } from './subtitles.service';

/**
 * Sous-titres d'un enseignement. Le fichier VTT public (`:lang.vtt`) est déclaré avant les routes
 * de l'église (`:lang`) pour que « fr.vtt » ne soit jamais pris pour une langue.
 */
@ApiTags('Sous-titres')
@ApiBearerAuth()
@Controller('teachings/:id/subtitles')
export class SubtitlesController {
  constructor(private readonly subtitles: SubtitlesService) {}

  /** Sous-titres publiés (WebVTT), mêmes règles d'accès que la lecture du message. */
  @Public()
  @Get(':lang.vtt')
  async vtt(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const found = await this.subtitles.publicVtt(id, parseLanguage(lang));
    if (!found) {
      throw new NotFoundException('Ces sous-titres ne sont pas disponibles.');
    }
    res.set({
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      ETag: found.etag,
      'Last-Modified': found.updatedAt.toUTCString(),
    });
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    res.send(found.vtt);
  }

  /** Église : état de la génération et pistes. */
  @Get()
  overview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.subtitles.overview(user.id, id);
  }

  /** Église : relance (409 si en cours ; écrase les pistes non relues, `force` aussi les relues). */
  @Post('generate')
  @HttpCode(200)
  generate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GenerateSubtitlesDto,
  ) {
    return this.subtitles.regenerate(user.id, id, dto.force === true);
  }

  /** Église : lignes d'une piste. */
  @Get(':lang')
  getTrack(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
  ) {
    return this.subtitles.getTrack(user.id, id, parseLanguage(lang));
  }

  /** Église : remplace les lignes d'une piste (devient EDITED). */
  @Put(':lang')
  updateTrack(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Body() dto: UpdateSubtitlesDto,
  ) {
    return this.subtitles.updateTrack(
      user.id,
      id,
      parseLanguage(lang),
      dto.cues,
    );
  }

  @Post(':lang/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
  ) {
    return this.subtitles.setPublished(user.id, id, parseLanguage(lang), true);
  }

  @Post(':lang/unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
  ) {
    return this.subtitles.setPublished(user.id, id, parseLanguage(lang), false);
  }
}

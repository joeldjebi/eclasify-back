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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import {
  AutoDubDto,
  PatchDubDto,
  PublishDubDto,
  PutDubDto,
} from './dto/dubbing.dto';
import { DubbingService, parseDubLanguage } from './dubbing.service';

/**
 * Doublage d'un enseignement : une piste audio par langue (fr ou en), fournie par l'église ou lue par
 * une voix de synthèse à partir des sous-titres traduits (doublage automatique).
 */
@ApiTags('Doublage')
@ApiBearerAuth()
@Controller('teachings/:id/dubs')
export class DubbingController {
  constructor(private readonly dubbing: DubbingService) {}

  /** État de la fonction et pistes doublées (tout rôle de la branche). */
  @Get()
  overview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dubbing.overview(user.id, id);
  }

  /** Rattache (ou remplace) la piste d'une langue : fichier déjà envoyé avec purpose=DUBBING. */
  @Put(':lang')
  put(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Body() dto: PutDubDto,
  ) {
    return this.dubbing.put(
      user.id,
      id,
      parseDubLanguage(lang),
      dto.mediaId,
      dto.offsetMs ?? 0,
    );
  }

  /**
   * Doublage automatique : une voix de synthèse (male, female) lit les sous-titres de la langue.
   * Relance possible (autre voix, sous-titres corrigés) ; publié dès qu'il est prêt, ou après
   * écoute si DUBBING_AI_AUTO_PUBLISH=false.
   */
  @Post(':lang/auto')
  @HttpCode(200)
  auto(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Body() dto: AutoDubDto,
  ) {
    return this.dubbing.generateAuto(
      user.id,
      id,
      parseDubLanguage(lang),
      dto.voice,
    );
  }

  /** Retraite la piste avec un nouveau décalage. */
  @Patch(':lang')
  patch(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Body() dto: PatchDubDto,
  ) {
    return this.dubbing.setOffset(
      user.id,
      id,
      parseDubLanguage(lang),
      dto.offsetMs,
    );
  }

  @Post(':lang/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
    @Body() dto: PublishDubDto,
  ) {
    return this.dubbing.setPublished(
      user.id,
      id,
      parseDubLanguage(lang),
      true,
      dto.listened === true,
    );
  }

  @Post(':lang/unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
  ) {
    return this.dubbing.setPublished(
      user.id,
      id,
      parseDubLanguage(lang),
      false,
    );
  }

  /** Supprime la piste, ses fichiers et l'enregistrement fourni. */
  @Delete(':lang')
  @HttpCode(200)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lang') lang: string,
  ) {
    return this.dubbing.remove(user.id, id, parseDubLanguage(lang));
  }
}

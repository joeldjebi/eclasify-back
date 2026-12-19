import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { MediaLibraryQueryDto } from './dto/media-library-query.dto';
import { UploadMediaDto } from './dto/upload-media.dto';
import { MediaLibraryService } from './media-library.service';
import { MAX_UPLOAD_BYTES } from './media-rules';
import { MediaService } from './media.service';

@ApiTags('Médias')
@ApiBearerAuth()
@Controller()
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly library: MediaLibraryService,
  ) {}

  /**
   * Envoyer un fichier (multipart : champs `file` et `kind`).
   * Audio : 300 Mo max, vidéo : 1 Go max, traités en arrière-plan (statut PROCESSING puis READY).
   * Image : 5 Mo max (JPEG, PNG, WebP). Document : 10 Mo max (PDF, JPEG, PNG).
   */
  @Post('branches/:branchId/media')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind', 'file'],
      properties: {
        kind: { type: 'string', enum: ['AUDIO', 'VIDEO', 'IMAGE', 'DOCUMENT'] },
        purpose: {
          type: 'string',
          enum: ['DUBBING'],
          description:
            'DUBBING : enregistrement de doublage (kind=AUDIO), à rattacher avec PUT /teachings/:id/dubs/:lang',
        },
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
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: UploadMediaDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.media.upload(user.id, branchId, dto.kind, file, dto.purpose);
  }

  /** Suivre l'état d'un fichier (PROCESSING, READY, FAILED). */
  @Get('media/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.findOne(user.id, id);
  }

  /**
   * Médiathèque : audios, vidéos et images du ministère, avec leur utilisation.
   * Filtres kind, status, inUse, search ; tri sort (createdAt, sizeBytes, durationSec, originalName) + order.
   * L'administrateur voit tout ; les autres membres qui publient voient leurs fichiers et ceux de leurs branches.
   */
  @Get('organizations/:orgId/media')
  listLibrary(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: MediaLibraryQueryDto,
  ) {
    return this.library.list(user.id, orgId, query);
  }

  /** Relancer le traitement d'un audio ou d'une vidéo en échec (administrateur ou auteur de l'envoi). */
  @Post('media/:id/retry')
  @HttpCode(200)
  retry(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.library.retry(user.id, id);
  }

  /** Supprimer un fichier inutilisé (administrateur ou auteur de l'envoi). */
  @Delete('media/:id')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.library.remove(user.id, id);
  }
}

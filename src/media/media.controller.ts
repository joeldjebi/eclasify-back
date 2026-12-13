import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
import { UploadMediaDto } from './dto/upload-media.dto';
import { MAX_UPLOAD_BYTES } from './media-rules';
import { MediaService } from './media.service';

@ApiTags('Médias')
@ApiBearerAuth()
@Controller()
export class MediaController {
  constructor(private readonly media: MediaService) {}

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
    return this.media.upload(user.id, branchId, dto.kind, file);
  }

  /** Suivre l'état d'un fichier (PROCESSING, READY, FAILED). */
  @Get('media/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.media.findOne(user.id, id);
  }
}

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
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { MEDIA_RULES } from '../media/media-rules';
import {
  DOCUMENT_TYPES,
  ReviewDocumentDto,
  UploadDocumentDto,
} from './dto/organization-documents.dto';
import { OrganizationDocumentsService } from './organization-documents.service';

/** Back-office : pièces justificatives pour la vérification du ministère (administrateur). */
@ApiTags('Organisations et branches')
@ApiBearerAuth()
@Controller('organizations/:orgId/documents')
export class OrganizationDocumentsController {
  constructor(private readonly documents: OrganizationDocumentsService) {}

  /** Pièces envoyées, liste de contrôle et statut de vérification du ministère. */
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.documents.list(user.id, orgId);
  }

  /** Envoyer une pièce (multipart : `type` et `file` ; PDF, JPEG ou PNG, 10 Mo max). */
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['type', 'file'],
      properties: {
        type: { type: 'string', enum: [...DOCUMENT_TYPES] },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MEDIA_RULES.DOCUMENT.maxBytes, files: 1 },
    }),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: UploadDocumentDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.documents.upload(user.id, orgId, dto.type, file);
  }

  /** Supprimer une pièce (tant que le ministère n'est pas vérifié et la pièce pas acceptée). */
  @Delete(':documentId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    await this.documents.remove(user.id, orgId, documentId);
  }
}

/** Super Admin : examen des pièces justificatives d'un ministère. */
@ApiTags('Super Admin — Organisations')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/organizations/:id/documents')
export class AdminOrganizationDocumentsController {
  constructor(private readonly documents: OrganizationDocumentsService) {}

  /** Pièces avec liens temporaires d'aperçu et de téléchargement, liste de contrôle. */
  @Get()
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.documents.adminList(id);
  }

  /** Accepter, refuser (motif obligatoire) ou remettre en attente une pièce. */
  @Patch(':documentId')
  review(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() dto: ReviewDocumentDto,
  ) {
    return this.documents.review(user.id, id, documentId, dto);
  }
}

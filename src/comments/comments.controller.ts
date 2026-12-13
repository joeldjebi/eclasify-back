import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { CommentModerationService } from './comment-moderation.service';
import { CommentsService } from './comments.service';
import {
  AdminModerationQueryDto,
  CommentsQueryDto,
  CreateCommentDto,
  ModerateCommentDto,
  ModerationQueryDto,
  RepliesQueryDto,
  ReportCommentDto,
  UpdateCommentDto,
} from './dto/comments.dto';

/** Lecture des commentaires (catalogue public, connexion facultative). */
@ApiTags('Commentaires (app mobile)')
@Public()
@Controller('catalog')
export class CatalogCommentsController {
  constructor(private readonly comments: CommentsService) {}

  /**
   * Commentaires principaux : `{ items, total, page, limit, commentsEnabled }`.
   * sort=top (épinglé, puis J'aime, puis récents) ou recent.
   */
  @Get('teachings/:id/comments')
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CommentsQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.comments.list(id, query, user);
  }

  /** Réponses d'un commentaire, de la plus ancienne à la plus récente. */
  @Get('comments/:id/replies')
  replies(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RepliesQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.comments.replies(id, query, user);
  }
}

/** Publier, modifier, supprimer, aimer et signaler (fidèle connecté). */
@ApiTags('Commentaires (app mobile)')
@ApiBearerAuth()
@Controller()
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly moderation: CommentModerationService,
  ) {}

  /**
   * Publier un commentaire ou une réponse (`parentId`). Limites : 5 par minute et 30 par heure
   * par fidèle (429), doublon identique dans la minute refusé (409), 2 liens au maximum (400).
   * Limite par fidèle plutôt que par adresse IP : beaucoup d'abonnés mobiles partagent la même IP.
   */
  @Post('teachings/:id/comments')
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCommentDto,
  ) {
    return this.comments.create(user, id, dto);
  }

  /** Modifier son commentaire (dans les 15 minutes). */
  @Patch('comments/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommentDto,
  ) {
    return this.comments.update(user, id, dto);
  }

  /** Supprimer : l'auteur, la modération de l'église ou le Super Admin. Renvoie `{ id, deleted }`. */
  @Delete('comments/:id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.comments.remove(user, id);
  }

  /** Aimer (idempotent) : `{ commentId, likedByMe, likeCount }`. */
  @Put('comments/:id/like')
  like(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.comments.like(user, id);
  }

  @Delete('comments/:id/like')
  unlike(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.comments.unlike(user, id);
  }

  /** Signaler (idempotent) : `{ commentId, reported }`. Masqué automatiquement à 3 signalements. */
  @Post('comments/:id/report')
  report(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportCommentDto,
  ) {
    return this.comments.report(user, id, dto);
  }

  /** Modération (équipe de l'église ou Super Admin) : hide, unhide, pin, unpin, dismiss. */
  @Patch('comments/:id/moderation')
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateCommentDto,
  ) {
    return this.moderation.moderate(user, id, dto);
  }

  /** Back-office : commentaires à modérer (REPORTED par défaut, VISIBLE ou HIDDEN). */
  @Get('organizations/:orgId/comments')
  listForOrganization(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: ModerationQueryDto,
  ) {
    return this.moderation.listForOrganization(user, orgId, query);
  }
}

/** Super Admin : commentaires de tous les ministères. */
@ApiTags('Super Admin — Commentaires')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/comments')
export class AdminCommentsController {
  constructor(private readonly moderation: CommentModerationService) {}

  @Get()
  list(@Query() query: AdminModerationQueryDto) {
    return this.moderation.listAll(query);
  }
}

import { Module } from '@nestjs/common';
import { CommentAccess } from './comment-access';
import { CommentModerationService } from './comment-moderation.service';
import {
  AdminCommentsController,
  CatalogCommentsController,
  CommentsController,
} from './comments.controller';
import { CommentsService } from './comments.service';

/** Commentaires des fidèles sur les enseignements et leur modération. */
@Module({
  controllers: [
    CatalogCommentsController,
    CommentsController,
    AdminCommentsController,
  ],
  providers: [CommentAccess, CommentsService, CommentModerationService],
})
export class CommentsModule {}

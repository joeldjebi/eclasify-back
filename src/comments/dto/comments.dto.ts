import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { CommentReportReason } from '../../generated/prisma/client';
import { COMMENT_MAX_LENGTH } from '../comment-rules';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

const trimOrUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

export const COMMENT_SORTS = ['top', 'recent'] as const;
export type CommentSort = (typeof COMMENT_SORTS)[number];

/** Commentaires d'un enseignement (catalogue public). */
export class CommentsQueryDto extends PaginationQueryDto {
  /** top : épinglé, puis les plus aimés, puis les plus récents ; recent : les plus récents */
  @IsOptional()
  @IsIn(COMMENT_SORTS)
  sort: CommentSort = 'top';
}

/** Réponses à un commentaire, de la plus ancienne à la plus récente. */
export class RepliesQueryDto extends PaginationQueryDto {}

export class CreateCommentDto {
  /** Texte du commentaire (1 à 1000 caractères, espaces de début et de fin retirés) */
  @trim()
  @IsString()
  @MinLength(1, { message: 'Le commentaire est vide.' })
  @MaxLength(COMMENT_MAX_LENGTH, {
    message: `Le commentaire ne peut pas dépasser ${COMMENT_MAX_LENGTH} caractères.`,
  })
  body!: string;

  /** Répondre à un commentaire (une réponse à une réponse est rattachée au commentaire principal) */
  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class UpdateCommentDto {
  @trim()
  @IsString()
  @MinLength(1, { message: 'Le commentaire est vide.' })
  @MaxLength(COMMENT_MAX_LENGTH, {
    message: `Le commentaire ne peut pas dépasser ${COMMENT_MAX_LENGTH} caractères.`,
  })
  body!: string;
}

export class ReportCommentDto {
  /** SPAM, ABUSE (insulte, harcèlement), HATE (haine), OFF_TOPIC (hors sujet) ou OTHER */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @IsEnum(CommentReportReason)
  reason!: CommentReportReason;

  /** Précision facultative (500 caractères au maximum) */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export const MODERATION_ACTIONS = [
  'hide',
  'unhide',
  'pin',
  'unpin',
  'dismiss',
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export class ModerateCommentDto {
  /**
   * hide (masquer), unhide (réafficher), pin / unpin (épingler, un seul commentaire principal
   * par enseignement), dismiss (ignorer les signalements d'un commentaire resté visible)
   */
  @IsIn(MODERATION_ACTIONS)
  action!: ModerationAction;

  /** Motif (pour hide), 500 caractères au maximum */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const MODERATION_FILTERS = ['VISIBLE', 'HIDDEN', 'REPORTED'] as const;
export type ModerationFilter = (typeof MODERATION_FILTERS)[number];

/** Liste de modération (back-office et Super Admin). */
export class ModerationQueryDto extends PaginationQueryDto {
  /** REPORTED (signalements en attente) par défaut, VISIBLE ou HIDDEN */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @IsIn(MODERATION_FILTERS)
  status: ModerationFilter = 'REPORTED';

  @IsOptional()
  @IsUUID()
  teachingId?: string;

  /** Commentaires des enseignements d'une branche */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** Recherche dans le texte du commentaire et le titre de l'enseignement */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class AdminModerationQueryDto extends ModerationQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

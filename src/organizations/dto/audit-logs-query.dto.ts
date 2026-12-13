import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

/** Types d'éléments suivis dans le journal d'activité d'une organisation. */
export const ACTIVITY_ENTITY_TYPES = [
  'organization',
  'branch',
  'teaching',
  'series',
  'comment',
  'media',
  'user',
] as const;
export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];

export class AuditLogsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(ACTIVITY_ENTITY_TYPES)
  entityType?: ActivityEntityType;

  /** Préfixe d'action, ex : « teaching » ou « teaching.publish » */
  @IsOptional()
  @Matches(/^[a-z_]+(\.[a-z_]+)*$/, { message: 'action : format invalide.' })
  action?: string;

  /** Actions d'une personne de l'équipe */
  @IsOptional()
  @IsUUID()
  actorId?: string;
}

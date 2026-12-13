import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  QueryBoolean,
  SORT_ORDERS,
  type SortOrder,
} from '../../common/dto/sort-query';
import { MediaKind } from '../../generated/prisma/client';

export const AUDIENCE_SORTS = [
  'title',
  'publishedAt',
  'listens',
  'secondsListened',
  'qualifiedListens',
  'uniqueListeners',
  'likes',
  'shares',
  'openedShares',
  'comments',
  'completionRate',
] as const;
export type AudienceSort = (typeof AUDIENCE_SORTS)[number];

/** Page Audience : statistiques par enseignement sur 7, 30 ou 90 jours. */
export class AudienceQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90])
  days: number = 30;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** Avec la branche : inclure ses sous-branches (par défaut : oui) */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeDescendants?: boolean;

  @IsOptional()
  @IsUUID()
  seriesId?: string;

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  @IsOptional()
  @IsIn([MediaKind.AUDIO, MediaKind.VIDEO])
  kind?: MediaKind;

  /** Recherche dans le titre */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Colonne de tri (uniqueListeners par défaut) */
  @IsOptional()
  @IsIn(AUDIENCE_SORTS)
  sort?: AudienceSort;

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

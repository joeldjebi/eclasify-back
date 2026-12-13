import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  QueryBoolean,
  SORT_ORDERS,
  type SortOrder,
} from '../../common/dto/sort-query';
import { MediaKind, MediaStatus } from '../../generated/prisma/client';

export const MEDIA_SORTS = [
  'createdAt',
  'sizeBytes',
  'durationSec',
  'originalName',
] as const;
export type MediaSort = (typeof MEDIA_SORTS)[number];

/** Médiathèque : fichiers audio, vidéo et images du ministère (pas les justificatifs). */
export class MediaLibraryQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn([MediaKind.AUDIO, MediaKind.VIDEO, MediaKind.IMAGE])
  kind?: MediaKind;

  @IsOptional()
  @IsIn(Object.values(MediaStatus))
  status?: MediaStatus;

  /** true : utilisés par un enseignement, une série ou le logo ; false : inutilisés */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  inUse?: boolean;

  /** Recherche dans le nom du fichier envoyé */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** createdAt (par défaut), sizeBytes, durationSec, originalName */
  @IsOptional()
  @IsIn(MEDIA_SORTS)
  sort?: MediaSort;

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

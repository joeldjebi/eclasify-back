import { OmitType, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SORT_ORDERS, type SortOrder } from '../../common/dto/sort-query';
import {
  AgeRating,
  ContentAccess,
  SeriesType,
} from '../../generated/prisma/client';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';

export class CreateSeriesDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** SERIES (série de prédications), PODCAST ou DRAMA (fiction en épisodes, ministères seulement) */
  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;

  /** Langue de la série (fr, en ; fr par défaut) : langue proposée pour ses épisodes */
  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  /** Image de couverture (média IMAGE déjà envoyé) ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  coverId?: string | null;

  /** Drama : mention d'âge ; null pour l'effacer */
  @IsOptional()
  @IsEnum(AgeRating)
  ageRating?: AgeRating | null;

  /** Drama : affiche verticale (média IMAGE, recadrée en 2:3) ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  posterId?: string | null;

  /** Modèle d'accès : gratuit seulement pour l'instant */
  @IsOptional()
  @IsEnum(ContentAccess)
  access?: ContentAccess;

  /**
   * Série préparée dans l'envoi groupé : invisible dans l'app tant que ses épisodes ne sont pas
   * envoyés (POST /series/:id/draft/publish).
   */
  @IsOptional()
  @IsBoolean()
  draft?: boolean;
}

export class UpdateSeriesDto extends PartialType(
  OmitType(CreateSeriesDto, ['draft'] as const),
) {}

/** Colonnes de tri de la liste des séries. */
export const SERIES_SORTS = ['createdAt', 'title', 'teachings'] as const;
export type SeriesSort = (typeof SERIES_SORTS)[number];

/** Filtres facultatifs de la liste des séries d'une branche (réponse : tableau, comme avant). */
export class SeriesQueryDto {
  /** Recherche dans le titre et la description */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;

  /** createdAt (par défaut), title, teachings (nombre d'épisodes) */
  @IsOptional()
  @IsIn(SERIES_SORTS)
  sort?: SeriesSort;

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

/** Nouvel ordre des épisodes : identifiants des enseignements de la série, du 1er au dernier. */
export class ReorderEpisodesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds!: string[];
}

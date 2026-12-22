import { applyDecorators } from '@nestjs/common';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  QueryBoolean,
  SORT_ORDERS,
  type SortOrder,
} from '../../common/dto/sort-query';
import { SEED_PATTERN } from '../../common/utils/seeded-order';
import { DEVICE_ID_PATTERN } from '../../engagement/visitor-hasher';
import {
  ContentGenre,
  MediaKind,
  SeriesType,
  TeachingStatus,
} from '../../generated/prisma/client';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';

/**
 * Graine d'ordre aléatoire (ex : générée par l'app à chaque ouverture) :
 * présente, la liste est mélangée de façon stable d'une page à l'autre ;
 * absente, l'ordre habituel est gardé (date ou nom).
 */
export function SeedField() {
  return applyDecorators(
    IsOptional(),
    Matches(SEED_PATTERN, {
      message: 'seed : 1 à 64 lettres, chiffres, « - » ou « _ ».',
    }),
  );
}

/** Filtre facultatif « langue du contenu » des listes publiques (fr, en). */
export function LanguageFilterField() {
  return applyDecorators(IsOptional(), IsIn(CONTENT_LANGUAGES));
}

/** Slug de thème : minuscules, chiffres et tirets. */
export const THEME_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Identifiant d'appareil de l'app (fidèle anonyme), généré à l'installation. */
export function DeviceIdField() {
  return applyDecorators(
    IsOptional(),
    Matches(DEVICE_ID_PATTERN, {
      message: 'deviceId : 8 à 128 lettres, chiffres, « - » ou « _ ».',
    }),
  );
}

/** Colonnes de tri des listes d'enseignements du back-office. */
export const TEACHING_SORTS = [
  'createdAt',
  'updatedAt',
  'publishedAt',
  'title',
  'episodeNumber',
] as const;
export type TeachingSort = (typeof TEACHING_SORTS)[number];

/** Nature du média : audio, vidéo, ou sans fichier (NONE). */
export const TEACHING_MEDIA_FILTERS = [
  MediaKind.AUDIO,
  MediaKind.VIDEO,
  'NONE',
] as const;
export type TeachingMediaFilter = (typeof TEACHING_MEDIA_FILTERS)[number];

/**
 * Filtres des listes d'enseignements du back-office ; tous facultatifs
 * (sans paramètre, la réponse est identique à l'ancienne : plus récents d'abord).
 */
export class BranchTeachingsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(TeachingStatus)
  status?: TeachingStatus;

  /**
   * Publication programmée : true = publiés à une date future, false = déjà visibles
   * (combiné avec status=PUBLISHED pour distinguer « Programmés » de « Publiés »).
   */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  scheduled?: boolean;

  /** Recherche dans le titre, la description et le nom du prédicateur */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID()
  seriesId?: string;

  /** Hors série uniquement */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  noSeries?: boolean;

  @IsOptional()
  @IsUUID()
  themeId?: string;

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  /** AUDIO, VIDEO ou NONE (sans fichier) */
  @IsOptional()
  @IsIn(TEACHING_MEDIA_FILTERS)
  kind?: TeachingMediaFilter;

  /** Genre : MESSAGE, FILM, DOCUMENTARY ou DRAMA */
  @IsOptional()
  @IsEnum(ContentGenre)
  genre?: ContentGenre;

  /** createdAt (par défaut), updatedAt, publishedAt, title, episodeNumber */
  @IsOptional()
  @IsIn(TEACHING_SORTS)
  sort?: TeachingSort;

  /** asc ou desc (desc par défaut, asc pour title et episodeNumber) */
  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

/** Liste à l'échelle de l'organisation : mêmes filtres, plus la branche. */
export class OrganizationTeachingsQueryDto extends BranchTeachingsQueryDto {
  /** Une branche précise (et ses sous-branches si includeDescendants) */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  includeDescendants?: boolean;
}

export class PublicTeachingsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  @IsOptional()
  @IsUUID()
  seriesId?: string;

  /** Serviteur de Dieu (identifiant de son profil) : ses enseignements seulement */
  @IsOptional()
  @IsUUID()
  servantId?: string;

  /** Recherche dans le titre */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Slug d'un thème, ex : « priere » */
  @IsOptional()
  @Matches(THEME_SLUG_PATTERN, { message: 'theme : slug de thème invalide.' })
  theme?: string;

  /** Langue du contenu (fr, en) ; sans valeur, toutes les langues */
  @LanguageFilterField()
  language?: ContentLanguage;

  /** Genre : MESSAGE, FILM, DOCUMENTARY ou DRAMA ; sans valeur, tous les genres */
  @IsOptional()
  @IsEnum(ContentGenre)
  genre?: ContentGenre;

  /** Ordre aléatoire stable (ignoré avec seriesId : les épisodes restent dans l'ordre ; ignoré avec search : pertinence) */
  @SeedField()
  seed?: string;
}

/** Séries publiques (ex : les dramas), de la plus récente à la plus ancienne. */
export class PublicSeriesQueryDto extends PaginationQueryDto {
  /** SERIES, PODCAST ou DRAMA ; sans valeur, tous les types */
  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Langue du contenu (fr, en) ; sans valeur, toutes les langues */
  @LanguageFilterField()
  language?: ContentLanguage;

  /** Ordre aléatoire stable ; sans graine, les plus récentes d'abord */
  @SeedField()
  seed?: string;
}

export class PublicOrganizationsQueryDto extends PaginationQueryDto {
  /** Code ISO du pays, ex : CI */
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Ordre aléatoire stable ; sans graine, ordre alphabétique */
  @SeedField()
  seed?: string;
}

/** Graine seule : ordre aléatoire stable d'une page (séries du ministère ou du pasteur, « À la une »). */
export class PublicOrganizationQueryDto {
  /** Ordre aléatoire stable ; sans graine, ordre habituel (les séries les plus récentes d'abord) */
  @SeedField()
  seed?: string;
}

export class ListenDto {
  /** Secondes écoutées pendant cette session d'écoute */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86_400)
  secondsListened?: number;

  /** Position atteinte (secondes) : si elle dépasse le seuil, une écoute qualifiée est comptée */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(172_800)
  positionSec?: number;

  /** Identifiant d'appareil (fidèle anonyme) : une écoute qualifiée par appareil et par jour */
  @DeviceIdField()
  deviceId?: string;
}

/** Téléchargement hors ligne réussi. */
export class DownloadDto {
  /** Identifiant d'appareil (fidèle anonyme) : un téléchargement compté par appareil */
  @DeviceIdField()
  deviceId?: string;

  /** Langue audio du fichier voulu (fr, en) : la version doublée si elle existe, sinon l'original */
  @IsOptional()
  @IsIn(['fr', 'en'])
  language?: 'fr' | 'en';
}

/** Écoute qualifiée (≥ 25 % de la durée ou ≥ 10 min), sans écoute brute. */
export class QualifyListenDto {
  /** Position atteinte dans l'enseignement, en secondes */
  @IsInt()
  @Min(0)
  @Max(172_800)
  positionSec!: number;

  @DeviceIdField()
  deviceId?: string;
}

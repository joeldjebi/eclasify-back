import { Transform, Type } from 'class-transformer';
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
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';
import {
  MediaKind,
  SeriesType,
  TeachingStatus,
} from '../../generated/prisma/client';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Fichiers qu'un serviteur peut envoyer : les enseignements (audio, vidéo) et leurs pochettes. */
export const SERVANT_MEDIA_KINDS = [
  MediaKind.AUDIO,
  MediaKind.VIDEO,
  MediaKind.IMAGE,
] as const;

export class UploadServantMediaDto {
  /** Nature du fichier : AUDIO, VIDEO ou IMAGE (pochette) */
  @IsIn(SERVANT_MEDIA_KINDS, {
    message: 'Choisissez un audio, une vidéo ou une image.',
  })
  kind!: MediaKind;
}

/** Série ou podcast créé en même temps que l'enseignement. */
export class NewServantSeriesDto {
  /** SERIES (série de prédications) ou PODCAST */
  @IsEnum(SeriesType, { message: 'Choisissez série ou podcast.' })
  type!: SeriesType;

  @trimmed()
  @IsString({ message: 'Donnez un titre à votre série ou podcast.' })
  @MinLength(2, { message: 'Donnez un titre à votre série ou podcast.' })
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** Image de couverture (IMAGE envoyée par POST /me/servant/media) */
  @IsOptional()
  @IsUUID()
  coverId?: string;
}

export class CreateServantTeachingDto {
  @trimmed()
  @IsString({ message: 'Donnez un titre à votre enseignement.' })
  @MinLength(2, { message: 'Donnez un titre à votre enseignement.' })
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(5000)
  description?: string;

  /** Langue du message (fr, en) ; par défaut celle de la série, sinon fr */
  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  /** Thèmes (0 à 3, identifiants de GET /catalog/themes) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3, { message: 'Trois thèmes au maximum.' })
  @ArrayUnique()
  @IsUUID('all', { each: true })
  themeIds?: string[];

  /** Audio ou vidéo envoyé par POST /me/servant/media */
  @IsUUID('all', { message: 'Ajoutez d’abord le fichier audio ou vidéo.' })
  mediaId!: string;

  /** Pochette (IMAGE envoyée par POST /me/servant/media) */
  @IsOptional()
  @IsUUID()
  coverId?: string;

  /** Série ou podcast existant (le numéro d'épisode est attribué) */
  @IsOptional()
  @IsUUID()
  seriesId?: string;

  /** Ou série / podcast créé à la volée (exclusif avec seriesId) */
  @IsOptional()
  @ValidateNested()
  @Type(() => NewServantSeriesDto)
  newSeries?: NewServantSeriesDto;

  /** true : publié tout de suite (visible dès que le fichier est prêt) ; false : brouillon */
  @IsBoolean({ message: 'Indiquez si vous publiez maintenant ou non.' })
  publish!: boolean;

  /** Les fidèles peuvent commenter (true par défaut) */
  @IsOptional()
  @IsBoolean()
  commentsEnabled?: boolean;
}

export class UpdateServantTeachingDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(2, { message: 'Donnez un titre à votre enseignement.' })
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3, { message: 'Trois thèmes au maximum.' })
  @ArrayUnique()
  @IsUUID('all', { each: true })
  themeIds?: string[];

  /** Pochette ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  coverId?: string | null;

  /** Série ou podcast ; null pour détacher l'enseignement */
  @IsOptional()
  @IsUUID()
  seriesId?: string | null;

  @IsOptional()
  @IsBoolean()
  commentsEnabled?: boolean;
}

export class ServantTeachingsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(TeachingStatus)
  status?: TeachingStatus;

  /** AUDIO ou VIDEO */
  @IsOptional()
  @IsIn([MediaKind.AUDIO, MediaKind.VIDEO])
  type?: MediaKind;

  @IsOptional()
  @IsUUID()
  seriesId?: string;
}

export class CreateServantSeriesDto {
  @IsOptional()
  @IsEnum(SeriesType, { message: 'Choisissez série ou podcast.' })
  type?: SeriesType;

  @trimmed()
  @IsString({ message: 'Donnez un titre à votre série ou podcast.' })
  @MinLength(2, { message: 'Donnez un titre à votre série ou podcast.' })
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  @IsOptional()
  @IsUUID()
  coverId?: string;
}

export class UpdateServantSeriesDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(2, { message: 'Donnez un titre à votre série ou podcast.' })
  @MaxLength(150)
  title?: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  /** Pochette ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  coverId?: string | null;
}

export class ServantSeriesQueryDto {
  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;
}

/** Nouvel ordre des épisodes : identifiants des enseignements de la série, du 1er au dernier. */
export class ReorderServantEpisodesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds!: string[];
}

/** Publier les brouillons d'une série ; sans liste : tous ses brouillons. */
export class PublishServantSeriesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds?: string[];
}

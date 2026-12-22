import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AgeRating,
  ContentAccess,
  ContentGenre,
} from '../../generated/prisma/client';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';

export class CreateTeachingDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  /** Langue du message (fr, en ; fr par défaut, ou celle de la série pour un épisode) */
  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  /** Prédicateur (par défaut : moi). Le désigner pour quelqu'un d'autre est réservé aux administrateurs. */
  @IsOptional()
  @IsUUID()
  preacherId?: string;

  /** Série ou podcast de la même branche ; null pour détacher l'enseignement de sa série */
  @IsOptional()
  @IsUUID()
  seriesId?: string | null;

  /** Numéro d'épisode dans la série ; null pour le retirer */
  @IsOptional()
  @IsInt()
  @Min(1)
  episodeNumber?: number | null;

  /** Jour où le message a été prêché (AAAA-MM-JJ) ; null pour l'effacer */
  @IsOptional()
  @IsISO8601(
    { strict: true, strictSeparator: true },
    { message: 'Indiquez la date du message au format AAAA-MM-JJ.' },
  )
  @MaxLength(10, {
    message: 'Indiquez la date du message au format AAAA-MM-JJ.',
  })
  preachedOn?: string | null;

  /** Versets de référence, ex : ["Jean 3:16", "Psaumes 23"] */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  bibleReferences?: string[];

  /** Audio ou vidéo de l'enseignement (média AUDIO ou VIDEO) ; remplace un lien YouTube */
  @IsOptional()
  @IsUUID()
  mediaId?: string | null;

  /**
   * Lien d'une vidéo YouTube, lue avec le lecteur officiel intégré, à la place d'un fichier
   * (remplace le fichier) ; null ou vide pour le retirer
   */
  @IsOptional()
  @IsString()
  @MaxLength(600)
  youtubeUrl?: string | null;

  /** Image de couverture (média IMAGE) ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  coverId?: string | null;

  /** Thèmes de besoin (0 à 3, identifiants de GET /catalog/themes) ; [] pour tout retirer */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3, { message: 'Trois thèmes au maximum.' })
  @ArrayUnique()
  @IsUUID('all', { each: true })
  themeIds?: string[];

  /** Les fidèles peuvent commenter (true par défaut) */
  @IsOptional()
  @IsBoolean()
  commentsEnabled?: boolean;

  /**
   * Genre : MESSAGE (par défaut), FILM, DOCUMENTARY, DRAMA (épisode d'une série DRAMA, déduit
   * de la série). Films, documentaires et dramas : vidéo, ministères seulement.
   */
  @IsOptional()
  @IsEnum(ContentGenre)
  genre?: ContentGenre;

  /** Mention d'âge (obligatoire pour publier un film, un documentaire ou un drama) ; null pour l'effacer */
  @IsOptional()
  @IsEnum(AgeRating)
  ageRating?: AgeRating | null;

  /** Affiche verticale (média IMAGE, recadrée en 2:3) ; null pour la retirer */
  @IsOptional()
  @IsUUID()
  posterId?: string | null;

  /** Modèle d'accès : gratuit seulement pour l'instant */
  @IsOptional()
  @IsEnum(ContentAccess)
  access?: ContentAccess;

  /**
   * Le ministère atteste détenir les droits de diffusion (obligatoire pour publier un film, un
   * documentaire ou un drama) ; false pour retirer l'attestation
   */
  @IsOptional()
  @IsBoolean()
  rightsAttested?: boolean;
}

export class UpdateTeachingDto extends PartialType(CreateTeachingDto) {}

export class PublishTeachingDto {
  /** Publication programmée (date future) ; immédiate si absente */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  scheduledAt?: Date;
}

/** Refus d'un film par le Super Admin (motif transmis au ministère). */
export class RejectFilmDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}

export class RejectTeachingDto {
  /** Motif transmis au prédicateur */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}

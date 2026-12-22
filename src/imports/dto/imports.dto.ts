import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';

/** Podcast à importer : lien de son flux RSS. */
export class AddFeedDto {
  @IsString()
  @MaxLength(1000)
  @Matches(/^https?:\/\/\S+$/i, {
    message: 'Collez le lien complet du flux RSS (https://…).',
  })
  url!: string;

  /** Langue des messages (fr par défaut) */
  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;
}

/** Une ligne de la liste : lien du fichier audio ou vidéo et son titre. */
export class LinkRowDto {
  @IsString()
  @MaxLength(2000)
  @Matches(/^https?:\/\/\S+$/i, {
    message: 'Chaque lien doit commencer par https://',
  })
  url!: string;

  /** Titre du message ; facultatif pour une vidéo YouTube (son titre est repris) */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  /** Date du message (AAAA-MM-JJ) */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'Indiquez la date du message au format AAAA-MM-JJ.',
  })
  preachedOn?: string;
}

/** Liste de liens (collée depuis Excel ou un fichier CSV). */
export class CreateLinksImportDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LinkRowDto)
  items!: LinkRowDto[];

  /** Le pasteur atteste que le ministère détient les droits sur ces enseignements */
  @IsBoolean()
  attest!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;
}

export class UpdateImportSourceDto {
  /** Nouveaux épisodes importés d'office */
  @IsOptional()
  @IsBoolean()
  autoSync?: boolean;

  /** Pause (false) ou reprise de l'import */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;
}

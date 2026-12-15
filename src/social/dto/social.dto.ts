import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  RANKING_TYPES,
  type RankingType,
} from '../../engagement/engagement-rules';
import { ShareChannel } from '../../generated/prisma/client';
import {
  DeviceIdField,
  LanguageFilterField,
  SeedField,
  THEME_SLUG_PATTERN,
} from '../../teachings/dto/teachings-query.dto';
import type { ContentLanguage } from '../../common/i18n/language';

const trimOrNull = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  );

/** Liste « Mes J'aime ». */
export class LikesQueryDto extends PaginationQueryDto {}

/** Créer un lien de partage. */
export class CreateShareDto {
  /** Canal choisi dans l'app : WHATSAPP, FACEBOOK, COPY (copier le lien) ou OTHER */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @IsEnum(ShareChannel)
  channel?: ShareChannel;

  /** Identifiant d'appareil (pour reconnaître une ouverture par l'auteur lui-même) */
  @DeviceIdField()
  deviceId?: string;
}

/** Ouverture d'un lien de partage depuis l'app. */
export class ResolveShareQueryDto {
  @DeviceIdField()
  deviceId?: string;
}

export class RankingsQueryDto {
  /** trending (tendances), most_liked, most_shared ou rising (en progression) */
  @IsOptional()
  @IsIn(RANKING_TYPES)
  type: RankingType = 'trending';

  /** Fenêtre glissante, en jours (1 à 30) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  days: number = 7;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;

  /** Slug d'un thème */
  @IsOptional()
  @Matches(THEME_SLUG_PATTERN, { message: 'theme : slug de thème invalide.' })
  theme?: string;

  /** Ville de la branche (sans tenir compte des majuscules) */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Langue du contenu (fr, en) ; sans valeur, toutes les langues */
  @LanguageFilterField()
  language?: ContentLanguage;
}

export class PreachersQueryDto extends PaginationQueryDto {
  /** Recherche dans le prénom et le nom */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Prédicateurs d'un ministère */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Ordre aléatoire stable ; sans graine, ordre alphabétique */
  @SeedField()
  seed?: string;
}

/** Présentation publique d'un prédicateur (null ou "" pour effacer). */
export class UpdatePreacherProfileDto {
  /** Titre affiché, ex : « Pasteur principal », « Évangéliste » */
  @IsOptional()
  @trimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(80)
  preacherTitle?: string | null;

  /** Courte présentation (1 000 caractères max.) */
  @IsOptional()
  @trimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  bio?: string | null;
}

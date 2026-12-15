import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDate,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CONTENT_LANGUAGES,
  type ContentLanguage,
} from '../../common/i18n/language';

/** Nombre maximal d'épisodes dans un même envoi groupé. */
export const MAX_BATCH_EPISODES = 100;

export const PUBLISH_MODES = ['NOW', 'SCHEDULE', 'DRAFT'] as const;
export const SCHEDULE_RHYTHMS = ['DAILY', 'WEEKLY', 'SAME_DAY'] as const;

/** Choix de publication retenus à l'étape « Publication » (repris tels quels à la reprise). */
export class SeriesDraftPlanDto {
  /** NOW : tout publier à l'envoi ; SCHEDULE : dates de chaque épisode ; DRAFT : garder en brouillon */
  @IsIn(PUBLISH_MODES)
  mode!: (typeof PUBLISH_MODES)[number];

  /** Rythme de la programmation : un épisode par jour, par semaine, ou tous le même jour */
  @IsOptional()
  @IsIn(SCHEDULE_RHYTHMS)
  rhythm?: (typeof SCHEDULE_RHYTHMS)[number];

  /** Premier jour (AAAA-MM-JJ, fuseau du ministère) */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  startDate?: string;

  /** Heure de publication (HH:mm, fuseau du ministère) */
  @IsOptional()
  @IsString()
  @MaxLength(5)
  time?: string;
}

/** Valeurs par défaut héritées par les épisodes (réglées à l'étape « La série »). */
export class SeriesDraftDefaultsDto {
  /** Format attendu des épisodes (filtre des fichiers proposés dans l'assistant) */
  @IsOptional()
  @IsIn(['AUDIO', 'VIDEO'])
  format?: 'AUDIO' | 'VIDEO';

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  themeIds?: string[];
}

export class SeriesDraftEpisodeDto {
  /** Identifiant renvoyé par un enregistrement précédent (mise à jour, sans doublon) */
  @IsOptional()
  @IsUUID()
  id?: string;

  /** Repère libre du navigateur, renvoyé tel quel pour relier la réponse à la ligne affichée */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  key?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  /** Langue de l'épisode (fr, en) ; par défaut, celle de la série */
  @IsOptional()
  @IsIn(CONTENT_LANGUAGES)
  language?: ContentLanguage;

  /** Audio ou vidéo déjà envoyé (POST /branches/:branchId/media) */
  @IsUUID()
  mediaId!: string;

  /** Prédicateur de l'épisode (par défaut : celui de la série, sinon moi) */
  @IsOptional()
  @IsUUID()
  preacherId?: string;

  /** Thèmes (par défaut : ceux de la série) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3, { message: 'Trois thèmes au maximum.' })
  @ArrayUnique()
  @IsUUID('all', { each: true })
  themeIds?: string[];

  /** Date de publication prévue ; null ou absente : à l'envoi */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  scheduledAt?: Date | null;
}

/**
 * Enregistrement du brouillon d'envoi groupé : la liste complète des épisodes, dans l'ordre.
 * Les épisodes du brouillon absents de la liste sont supprimés (retirés par l'utilisateur).
 */
export class SaveSeriesDraftDto {
  @IsArray()
  @ArrayMaxSize(MAX_BATCH_EPISODES, {
    message: `${MAX_BATCH_EPISODES} épisodes au maximum par envoi.`,
  })
  @ValidateNested({ each: true })
  @Type(() => SeriesDraftEpisodeDto)
  episodes!: SeriesDraftEpisodeDto[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SeriesDraftPlanDto)
  plan?: SeriesDraftPlanDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SeriesDraftDefaultsDto)
  defaults?: SeriesDraftDefaultsDto;
}

/** Envoi final : rien à fournir, les dates enregistrées sur les épisodes font foi. */
export class PublishSeriesDraftDto {
  /** Garde-fou : nombre d'épisodes affichés à l'écran (refus si le brouillon a changé entre-temps) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_BATCH_EPISODES)
  expectedCount?: number;
}

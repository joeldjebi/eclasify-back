import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  ImpactReason,
  TestimonyFormat,
  TestimonyStatus,
} from '../../generated/prisma/client';
import {
  cleanTestimonyText,
  IMPACT_MAX_REASONS,
  TESTIMONY_MAX_LENGTH,
  TESTIMONY_MIN_LENGTH,
} from '../testimony-rules';

const trimOrUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

const upper = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );

const toBoolean = () =>
  Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  );

export class ImpactDto {
  /** Ce que la prédication vous a apporté : 1 à 3 raisons */
  @IsArray({ message: 'Choisissez ce que ce message vous a apporté.' })
  @ArrayMinSize(1, { message: 'Choisissez au moins une raison.' })
  @ArrayMaxSize(IMPACT_MAX_REASONS, {
    message: `Choisissez ${IMPACT_MAX_REASONS} raisons au maximum.`,
  })
  @IsEnum(ImpactReason, {
    each: true,
    message: "Une des raisons choisies n'est pas reconnue.",
  })
  reasons!: ImpactReason[];

  /**
   * Témoignage facultatif (20 à 500 caractères, texte brut), relu par l'église avant publication.
   * Absent : le témoignage existant est conservé ; null ou vide : il est retiré.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanTestimonyText(value) || null : value,
  )
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MinLength(TESTIMONY_MIN_LENGTH, {
    message: `Votre témoignage est un peu court : ${TESTIMONY_MIN_LENGTH} caractères au minimum.`,
  })
  @MaxLength(TESTIMONY_MAX_LENGTH, {
    message: `Votre témoignage ne peut pas dépasser ${TESTIMONY_MAX_LENGTH} caractères.`,
  })
  testimony?: string | null;

  /** Publier le témoignage sans votre prénom (« Un fidèle ») ; refusé pour la voix et la vidéo */
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  /**
   * Format du témoignage : TEXT (par défaut), VOICE (note vocale) ou VIDEO. Avec VOICE ou
   * VIDEO : `mediaId` (envoyé par POST /testimonies/media) et `consentMedia: true` obligatoires.
   */
  @IsOptional()
  @IsEnum(TestimonyFormat)
  format?: TestimonyFormat;

  /** Fichier envoyé par POST /testimonies/media (voix et vidéo) */
  @IsOptional()
  @IsUUID('all')
  mediaId?: string;

  /** Consentement : « Ma voix / mon visage pourra être vu(e) par les fidèles si l'église publie mon témoignage » */
  @IsOptional()
  @IsBoolean()
  consentMedia?: boolean;

  /** « J'étais présent au culte » : débloque le témoignage sans les 80 % d'écoute (relecture obligatoire) */
  @IsOptional()
  @IsBoolean()
  attendedService?: boolean;
}

/** Témoignage sur une série ou un podcast : comme ImpactDto, plus l'épisode (facultatif). */
export class SeriesTestimonyDto extends ImpactDto {
  /** Épisode concerné ; absent : le plus écouté de la série */
  @IsOptional()
  @IsUUID('all')
  episodeId?: string;
}

/** Pagination par curseur (identifiant du dernier élément reçu). */
export class CursorQueryDto {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

export class FeaturedQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  limit: number = 10;
}

export class ReportTestimonyDto {
  /** Précision facultative (500 caractères au maximum) */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const TESTIMONY_MODERATION_ACTIONS = ['approve', 'reject'] as const;
export type TestimonyModerationAction =
  (typeof TESTIMONY_MODERATION_ACTIONS)[number];

export class ModerateTestimonyDto {
  /** approve (publier) ou reject (refuser, motif obligatoire) */
  @IsIn(TESTIMONY_MODERATION_ACTIONS)
  action!: TestimonyModerationAction;

  /** Motif du refus, communiqué au fidèle (500 caractères au maximum) */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** Back-office de l'église : témoignages des branches modérées. */
export class OrgTestimoniesQueryDto extends CursorQueryDto {
  /** PENDING (par défaut), APPROVED ou REJECTED */
  @IsOptional()
  @upper()
  @IsEnum(TestimonyStatus)
  status: TestimonyStatus = TestimonyStatus.PENDING;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsUUID()
  teachingId?: string;
}

/** Super Admin : tous les ministères. */
export class AdminTestimoniesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @upper()
  @IsEnum(TestimonyStatus)
  status?: TestimonyStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** true : masqués seulement ; false : visibles seulement */
  @IsOptional()
  @toBoolean()
  @IsBoolean()
  hidden?: boolean;

  /** Recherche dans le texte et le titre de la prédication */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class AdminTestimonyVisibilityDto {
  /** true : masquer ; false : réafficher */
  @IsBoolean()
  hidden!: boolean;

  /** Motif (obligatoire pour masquer), 500 caractères au maximum */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

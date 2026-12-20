import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  IntercessionMode,
  VerificationStatus,
} from '../../../generated/prisma/client';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { PrayerCursorDto } from '../../dto/prayer.dto';
import {
  COMMITMENT_DAYS_MAX,
  COMMITMENT_DAYS_MIN,
  COMMITMENT_NOTE_MAX,
  COMMITMENT_TIMES_MAX,
  COMMITMENT_TIMES_MIN,
  INTERCESSOR_BIO_MAX,
  INTERCESSOR_NAME_MAX,
  INTERCESSOR_NAME_MIN,
  INTERCESSOR_REPORT_REASON_MAX,
} from '../intercession-rules';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const upper = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );

export class ApplyIntercessorDto {
  /** Nom affiché aux fidèles (2 à 80 caractères) */
  @trimmed()
  @IsString({ message: 'Indiquez le nom affiché aux fidèles.' })
  @MinLength(INTERCESSOR_NAME_MIN, {
    message: 'Indiquez le nom affiché aux fidèles.',
  })
  @MaxLength(INTERCESSOR_NAME_MAX)
  displayName!: string;

  /** Présentation (500 caractères au maximum) */
  @trimmed()
  @IsString({ message: 'Présentez-vous en quelques mots.' })
  @MinLength(1, { message: 'Présentez-vous en quelques mots.' })
  @MaxLength(INTERCESSOR_BIO_MAX, {
    message: `Votre présentation ne peut pas dépasser ${INTERCESSOR_BIO_MAX} caractères.`,
  })
  bio!: string;

  /**
   * Ignoré : la photo du profil est le selfie du compte (2026-12-20). Encore accepté pour
   * les versions de l'app déjà installées, qui l'envoient.
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  photoUrl?: string | null;

  /** Église de rattachement (vérifiée), facultatif et déclaratif */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  organizationId?: string | null;
}

/** Seuls la présentation et la photo se modifient, sans nouvelle validation. */
export class UpdateIntercessorDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(1, { message: 'Présentez-vous en quelques mots.' })
  @MaxLength(INTERCESSOR_BIO_MAX, {
    message: `Votre présentation ne peut pas dépasser ${INTERCESSOR_BIO_MAX} caractères.`,
  })
  bio?: string;

  /**
   * Ignoré : la photo du profil est le selfie du compte (2026-12-20). Encore accepté pour
   * les versions de l'app déjà installées, qui l'envoient.
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  photoUrl?: string | null;
}

export class ReportIntercessorDto {
  @trimmed()
  @IsString({ message: 'Expliquez brièvement votre signalement.' })
  @MinLength(3, { message: 'Expliquez brièvement votre signalement.' })
  @MaxLength(INTERCESSOR_REPORT_REASON_MAX)
  reason!: string;
}

/** Créneaux de prière : ONCE (un jour) ou DAILY (`days` jours), 1 à 3 heures locales « HH:mm ». */
export class ScheduleDto {
  @upper()
  @IsEnum(IntercessionMode, {
    message: 'Choisissez « une fois » ou « chaque jour ».',
  })
  mode!: IntercessionMode;

  /** 1 à 40 (ignoré pour ONCE) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(COMMITMENT_DAYS_MIN)
  @Max(COMMITMENT_DAYS_MAX)
  days?: number;

  @IsArray({ message: 'Choisissez de 1 à 3 heures de prière.' })
  @ArrayMinSize(COMMITMENT_TIMES_MIN, {
    message: 'Choisissez de 1 à 3 heures de prière.',
  })
  @ArrayMaxSize(COMMITMENT_TIMES_MAX, {
    message: 'Choisissez de 1 à 3 heures de prière.',
  })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    each: true,
    message: 'Les heures s’écrivent HH:mm, par exemple 06:30.',
  })
  times!: string[];

  /** Mot d'encouragement visible du fidèle (280 caractères) ; null l'efface */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(COMMITMENT_NOTE_MAX, {
    message: `Votre mot ne peut pas dépasser ${COMMITMENT_NOTE_MAX} caractères.`,
  })
  note?: string | null;
}

/** Modification : mêmes champs, tous facultatifs (les absents gardent leur valeur). */
export class UpdateCommitmentDto {
  @IsOptional()
  @upper()
  @IsEnum(IntercessionMode)
  mode?: IntercessionMode;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(COMMITMENT_DAYS_MIN)
  @Max(COMMITMENT_DAYS_MAX)
  days?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(COMMITMENT_TIMES_MIN, {
    message: 'Choisissez de 1 à 3 heures de prière.',
  })
  @ArrayMaxSize(COMMITMENT_TIMES_MAX, {
    message: 'Choisissez de 1 à 3 heures de prière.',
  })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    each: true,
    message: 'Les heures s’écrivent HH:mm, par exemple 06:30.',
  })
  times?: string[];

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(COMMITMENT_NOTE_MAX, {
    message: `Votre mot ne peut pas dépasser ${COMMITMENT_NOTE_MAX} caractères.`,
  })
  note?: string | null;
}

export class OpenRequestsQueryDto extends PrayerCursorDto {
  /** Slug d'un besoin, ou « other » */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  need?: string;
}

export const ADMIN_INTERCESSOR_SORTS = [
  'createdAt',
  'displayName',
  'profileUpdatedAt',
] as const;

export class AdminIntercessorsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @upper()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  /** Recherche : nom affiché, nom ou téléphone du fidèle */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  /** Code ISO du pays (ex : CI) */
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @IsOptional()
  @IsIn(ADMIN_INTERCESSOR_SORTS)
  sort?: (typeof ADMIN_INTERCESSOR_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export const ADMIN_INTERCESSOR_STATUSES = [
  VerificationStatus.VERIFIED,
  VerificationStatus.REJECTED,
  VerificationStatus.SUSPENDED,
] as const;

export class SetIntercessorStatusDto {
  @upper()
  @IsIn(ADMIN_INTERCESSOR_STATUSES)
  status!: (typeof ADMIN_INTERCESSOR_STATUSES)[number];

  /** Motif : obligatoire pour un refus ou une suspension */
  @ValidateIf(
    (o: SetIntercessorStatusDto) =>
      o.status !== VerificationStatus.VERIFIED || o.note !== undefined,
  )
  @trimmed()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note?: string;
}

export class CheckInDto {
  /** Créneau pointé « HH:mm » ; absent : le créneau du jour le plus récent déjà commencé */
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'Les heures s’écrivent HH:mm, par exemple 06:30.',
  })
  time?: string;
}

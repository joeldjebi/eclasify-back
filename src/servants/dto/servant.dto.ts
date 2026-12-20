import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { VerificationStatus } from '../../generated/prisma/client';
import {
  SERVANT_BIO_MAX,
  SERVANT_CITY_MAX,
  SERVANT_ICON_KEYS,
  SERVANT_NAME_MAX,
  SERVANT_NAME_MIN,
  SERVANT_REPORT_REASON_MAX,
} from '../servant-rules';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const upper = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );
const bool = () =>
  Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  );

/* ───────── Fidèle : demande et profil ───────── */

export class ApplyServantDto {
  /** Identifiant du type choisi (parmi les types actifs) */
  @IsUUID('4', { message: 'Choisissez votre ministère : pasteur, prophète…' })
  typeId!: string;

  /** Nom public, ex : « Prophète Jean K. » */
  @trimmed()
  @IsString({ message: 'Indiquez votre nom public.' })
  @MinLength(SERVANT_NAME_MIN, { message: 'Indiquez votre nom public.' })
  @MaxLength(SERVANT_NAME_MAX)
  displayName!: string;

  @trimmed()
  @IsString({ message: 'Présentez votre ministère en quelques mots.' })
  @MinLength(1, { message: 'Présentez votre ministère en quelques mots.' })
  @MaxLength(SERVANT_BIO_MAX, {
    message: `Votre présentation ne peut pas dépasser ${SERVANT_BIO_MAX} caractères.`,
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

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(SERVANT_CITY_MAX)
  city?: string | null;

  /** Réseaux : { facebook, youtube, instagram, tiktok, website } (liens https) */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsObject()
  links?: Record<string, unknown> | null;

  /** Déclaration sur l'honneur : je ne dirige aucune église et n'y prêche pas */
  @Equals(true, {
    message:
      'Confirmez que vous ne dirigez aucune église et n’y prêchez pas. Sinon, inscrivez votre ministère sur pro.eclesify.com.',
  })
  noChurch!: boolean;
}

/** Tous facultatifs. Nom ou type modifié : le profil repasse en validation. */
export class UpdateServantDto {
  @IsOptional()
  @IsUUID('4', { message: 'Choisissez votre ministère : pasteur, prophète…' })
  typeId?: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(SERVANT_NAME_MIN, { message: 'Indiquez votre nom public.' })
  @MaxLength(SERVANT_NAME_MAX)
  displayName?: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(1, { message: 'Présentez votre ministère en quelques mots.' })
  @MaxLength(SERVANT_BIO_MAX, {
    message: `Votre présentation ne peut pas dépasser ${SERVANT_BIO_MAX} caractères.`,
  })
  bio?: string;

  /** Ignoré (selfie du compte) ; accepté pour les versions de l'app déjà installées. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  photoUrl?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(SERVANT_CITY_MAX)
  city?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsObject()
  links?: Record<string, unknown> | null;
}

/** Identité (multipart : champs + fichier `selfie`) */
export class SubmitServantKycDto {
  @trimmed()
  @IsString({ message: 'Indiquez vos nom et prénoms, comme sur votre pièce.' })
  @MinLength(3, {
    message: 'Indiquez vos nom et prénoms, comme sur votre pièce.',
  })
  @MaxLength(120)
  fullName!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(40)
  idType?: string;

  @trimmed()
  @IsString({ message: 'Indiquez le numéro de votre pièce d’identité.' })
  @MinLength(4, { message: 'Indiquez le numéro de votre pièce d’identité.' })
  @MaxLength(40)
  idNumber!: string;
}

export class ReportServantDto {
  @trimmed()
  @IsString({ message: 'Expliquez brièvement votre signalement.' })
  @MinLength(3, { message: 'Expliquez brièvement votre signalement.' })
  @MaxLength(SERVANT_REPORT_REASON_MAX)
  reason!: string;
}

/* ───────── Public ───────── */

export class ServantDirectoryQueryDto extends PaginationQueryDto {
  /** Identifiant fixe du type (ex : prophete) */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  /** Code ISO du pays (ex : CI) */
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;
}

export class ServantTypesQueryDto {
  /** true : seulement les types qui ont au moins un serviteur validé */
  @IsOptional()
  @bool()
  @IsBoolean()
  nonEmpty?: boolean;
}

/* ───────── Super Admin (console en français) ───────── */

export class AdminServantsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @upper()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsUUID()
  typeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  /** true : seulement les profils signalés */
  @IsOptional()
  @bool()
  @IsBoolean()
  reported?: boolean;
}

export class SetServantStatusDto {
  @upper()
  @IsIn([
    VerificationStatus.VERIFIED,
    VerificationStatus.REJECTED,
    VerificationStatus.SUSPENDED,
  ])
  status!: VerificationStatus;

  /** Motif : obligatoire pour un refus ou une suspension */
  @ValidateIf(
    (o: SetServantStatusDto) =>
      o.status !== VerificationStatus.VERIFIED || o.note !== undefined,
  )
  @trimmed()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note?: string;

  /** Correction du type au moment de valider (facultatif) */
  @IsOptional()
  @IsUUID()
  typeId?: string;
}

export class CreateServantTypeDto {
  /** Identifiant fixe (facultatif : tiré du nom) */
  @IsOptional()
  @trimmed()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message:
      'L’identifiant ne contient que des minuscules, chiffres et tirets.',
  })
  @MaxLength(60)
  slug?: string;

  @trimmed()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(60)
  nameEn?: string;

  @trimmed()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  namePlural!: string;

  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(60)
  namePluralEn?: string;

  @IsIn(SERVANT_ICON_KEYS)
  iconKey!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** Mêmes champs, tous facultatifs (l'identifiant fixe ne change pas). */
export class UpdateServantTypeDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(60)
  nameEn?: string | null;

  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  namePlural?: string;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(60)
  namePluralEn?: string | null;

  @IsOptional()
  @IsIn(SERVANT_ICON_KEYS)
  iconKey?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderServantTypesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class RejectServantKycDto {
  @trimmed()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note!: string;
}

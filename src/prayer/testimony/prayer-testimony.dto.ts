import { Transform, Type } from 'class-transformer';
import {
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
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  TestimonyFormat,
  TestimonyStatus,
} from '../../generated/prisma/client';
import { cleanPrayerText } from '../prayer-rules';
import {
  PT_CITY_MAX,
  PT_REASON_MAX,
  PT_TEXT_MAX,
  PT_TEXT_MIN,
  PT_THANKS_MAX,
} from './prayer-testimony.rules';

const cleaned = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanPrayerText(value) : value,
  );
const upper = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );
const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Le texte est obligatoire à l'écrit ; avec une note vocale ou une vidéo, il est facultatif. */
const textRequired = (o: { format?: TestimonyFormat; text?: unknown }) =>
  !isMediaFormat(o.format) || (typeof o.text === 'string' && o.text !== '');

export const isMediaFormat = (f: TestimonyFormat | undefined) =>
  f === TestimonyFormat.VOICE || f === TestimonyFormat.VIDEO;

export class CreatePrayerTestimonyDto {
  @ValidateIf(textRequired)
  @cleaned()
  @IsString()
  @MinLength(PT_TEXT_MIN, {
    message: `Votre témoignage est un peu court : ${PT_TEXT_MIN} caractères au minimum.`,
  })
  @MaxLength(PT_TEXT_MAX, {
    message: `Votre témoignage ne peut pas dépasser ${PT_TEXT_MAX} caractères.`,
  })
  text?: string;

  @IsBoolean()
  anonymous!: boolean;

  /** Mot de remerciement aux intercesseurs (≤ 280) */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(PT_THANKS_MAX, {
    message: `Votre mot de remerciement ne peut pas dépasser ${PT_THANKS_MAX} caractères.`,
  })
  thanksNote?: string | null;

  /** Ville facultative (≤ 60), affichée sous le témoignage public ; null ou vide l'efface */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(PT_CITY_MAX, {
    message: `Le nom de la ville ne peut pas dépasser ${PT_CITY_MAX} caractères.`,
  })
  city?: string | null;

  /** Accepte que le témoignage apparaisse sur la page publique des intercesseurs qui ont prié */
  @IsBoolean()
  publicConsent!: boolean;

  /**
   * TEXT (par défaut), VOICE (note vocale) ou VIDEO. Avec VOICE ou VIDEO : `mediaId` (envoyé par
   * POST /testimonies/media), `consentMedia: true`, pas d'anonymat ; le texte devient facultatif.
   */
  @IsOptional()
  @upper()
  @IsEnum(TestimonyFormat)
  format?: TestimonyFormat;

  /** Fichier envoyé par POST /testimonies/media (voix et vidéo) */
  @IsOptional()
  @IsUUID()
  mediaId?: string;

  /** « Ma voix / mon visage pourra être entendu(e) / vu(e) par les intercesseurs, et par les fidèles si le témoignage est publié » */
  @IsOptional()
  @IsBoolean()
  consentMedia?: boolean;
}

export class UpdatePrayerTestimonyDto {
  @IsOptional()
  @ValidateIf(textRequired)
  @cleaned()
  @IsString()
  @MinLength(PT_TEXT_MIN, {
    message: `Votre témoignage est un peu court : ${PT_TEXT_MIN} caractères au minimum.`,
  })
  @MaxLength(PT_TEXT_MAX, {
    message: `Votre témoignage ne peut pas dépasser ${PT_TEXT_MAX} caractères.`,
  })
  text?: string;

  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(PT_THANKS_MAX, {
    message: `Votre mot de remerciement ne peut pas dépasser ${PT_THANKS_MAX} caractères.`,
  })
  thanksNote?: string | null;

  /** Ville facultative (≤ 60), affichée sous le témoignage public ; null ou vide l'efface */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @trimmed()
  @IsString()
  @MaxLength(PT_CITY_MAX, {
    message: `Le nom de la ville ne peut pas dépasser ${PT_CITY_MAX} caractères.`,
  })
  city?: string | null;

  @IsOptional()
  @IsBoolean()
  publicConsent?: boolean;

  /**
   * TEXT (par défaut), VOICE (note vocale) ou VIDEO. Avec VOICE ou VIDEO : `mediaId` (envoyé par
   * POST /testimonies/media), `consentMedia: true`, pas d'anonymat ; le texte devient facultatif.
   */
  @IsOptional()
  @upper()
  @IsEnum(TestimonyFormat)
  format?: TestimonyFormat;

  /** Fichier envoyé par POST /testimonies/media (voix et vidéo) */
  @IsOptional()
  @IsUUID()
  mediaId?: string;

  /** « Ma voix / mon visage pourra être entendu(e) / vu(e) par les intercesseurs, et par les fidèles si le témoignage est publié » */
  @IsOptional()
  @IsBoolean()
  consentMedia?: boolean;
}

/** Corps facultatif de POST /me/prayer-requests/:id/answered */
export class MarkAnsweredDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => CreatePrayerTestimonyDto)
  testimony?: CreatePrayerTestimonyDto;
}

export class ReportPrayerTestimonyDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(PT_REASON_MAX)
  reason?: string;
}

export const PT_ADMIN_SORTS = [
  'createdAt',
  'submittedAt',
  'moderatedAt',
] as const;

export class AdminPrayerTestimoniesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @upper()
  @IsEnum(TestimonyStatus)
  status?: TestimonyStatus;

  /** true : seulement les témoignages masqués */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  hidden?: boolean;

  @IsOptional()
  @IsIn(PT_ADMIN_SORTS)
  sort?: (typeof PT_ADMIN_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export class ModeratePrayerTestimonyDto {
  @upper()
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  /** Motif : obligatoire pour un refus, communiqué au fidèle */
  @ValidateIf((o: ModeratePrayerTestimonyDto) => o.status === 'REJECTED')
  @trimmed()
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif du refus.' })
  @MaxLength(PT_REASON_MAX)
  reason?: string;
}

export class HidePrayerTestimonyDto {
  @IsBoolean()
  hidden!: boolean;

  @ValidateIf((o: HidePrayerTestimonyDto) => o.hidden)
  @trimmed()
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif du masquage.' })
  @MaxLength(PT_REASON_MAX)
  reason?: string;
}

export const DIRECTORY_SORTS = ['answered', 'recent'] as const;

export class IntercessorDirectoryQueryDto extends PaginationQueryDto {
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(80)
  q?: string;

  /** Code ISO2 du pays */
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @IsOptional()
  @IsIn(DIRECTORY_SORTS)
  sort?: (typeof DIRECTORY_SORTS)[number];
}

/** Liste publique de tous les témoignages d'exaucement publiés (« Voir tout » de l'accueil) */
export class AllPublicTestimoniesQueryDto extends PaginationQueryDto {}

export class PublicTestimoniesQueryDto {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 10;
}

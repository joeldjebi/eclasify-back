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
import { TestimonyStatus } from '../../generated/prisma/client';
import { cleanPrayerText } from '../prayer-rules';
import {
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

export class CreatePrayerTestimonyDto {
  @cleaned()
  @IsString()
  @MinLength(PT_TEXT_MIN, {
    message: `Votre témoignage est un peu court : ${PT_TEXT_MIN} caractères au minimum.`,
  })
  @MaxLength(PT_TEXT_MAX, {
    message: `Votre témoignage ne peut pas dépasser ${PT_TEXT_MAX} caractères.`,
  })
  text!: string;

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

  /** Accepte que le témoignage apparaisse sur la page publique des intercesseurs qui ont prié */
  @IsBoolean()
  publicConsent!: boolean;
}

export class UpdatePrayerTestimonyDto {
  @IsOptional()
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

  @IsOptional()
  @IsBoolean()
  publicConsent?: boolean;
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

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

export class RegisterDeviceDto {
  /** Jeton FCM de l'appareil */
  @trim()
  @IsString()
  @MinLength(20)
  @MaxLength(1024)
  token!: string;

  @IsIn(['ios', 'android'])
  platform!: 'ios' | 'android';

  /** Langue de l'app (fr, en) */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(10)
  locale?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}

/** Notifications d'accompagnement envoyées par le serveur, type par type (absent : inchangé). */
export class PushCompanionPreferenceDto {
  @IsOptional()
  @IsBoolean()
  popular?: boolean;

  @IsOptional()
  @IsBoolean()
  testimony?: boolean;
}

export class PushPreferenceDto {
  /** Absent : inchangé (seuls les types d'accompagnement sont modifiés). */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => PushCompanionPreferenceDto)
  companion?: PushCompanionPreferenceDto;
}

export class PushOpenedDto {
  @IsUUID()
  campaignId!: string;
}

/** Compteur d'un jour et d'un type de suggestion programmée par l'app. */
export class CompanionAppStatItemDto {
  /** Date locale du téléphone */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @IsIn(['resume', 'needs'])
  type!: 'resume' | 'needs';

  /** Au plus une suggestion par jour et par téléphone : de petits nombres */
  @IsInt()
  @Min(0)
  @Max(5)
  sent!: number;

  @IsInt()
  @Min(0)
  @Max(5)
  opened!: number;
}

/** Compteurs anonymes envoyés par l'app (sans compte, sans contenu ni besoin). */
export class CompanionAppStatsDto {
  @IsIn(['ios', 'android'])
  platform!: 'ios' | 'android';

  @IsArray()
  @ArrayMaxSize(62)
  @ValidateNested({ each: true })
  @Type(() => CompanionAppStatItemDto)
  items!: CompanionAppStatItemDto[];
}

export class CompanionStatsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

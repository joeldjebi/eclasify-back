import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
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

import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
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

export class PushPreferenceDto {
  @IsBoolean()
  enabled!: boolean;
}

export class PushOpenedDto {
  @IsUUID()
  campaignId!: string;
}

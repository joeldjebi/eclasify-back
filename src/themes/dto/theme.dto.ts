import { PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { THEME_SLUG_PATTERN } from '../../teachings/dto/teachings-query.dto';

export class CreateThemeDto {
  /** Identifiant lisible, ex : « famille-couple » (minuscules, chiffres, tirets) */
  @Matches(THEME_SLUG_PATTERN, {
    message: 'slug : minuscules, chiffres et tirets uniquement.',
  })
  @MaxLength(60)
  slug!: string;

  /** Nom affiché, ex : « Famille & couple » */
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  /** Nom anglais, ex : « Family & Marriage » ; vide ou null : le nom français est utilisé */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  nameEn?: string | null;

  /** Nom d'icône interprété par les applications, ex : « family » */
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'iconKey : minuscules, chiffres et tirets uniquement.',
  })
  @MaxLength(40)
  iconKey!: string;

  /** Position dans les listes (croissante) */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateThemeDto extends PartialType(CreateThemeDto) {}

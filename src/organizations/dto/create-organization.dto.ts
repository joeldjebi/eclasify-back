import {
  IsOptional,
  IsString,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateOrganizationDto {
  /** Pays de l'organisation (code ISO à 2 lettres, pays actif), ex : CI */
  @IsString()
  @Length(2, 2)
  country!: string;

  /** Nom du ministère, ex : Ministère de la Grâce */
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** Nom de l'église mère (par défaut : « Église mère ») */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  mainBranchName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string;
}

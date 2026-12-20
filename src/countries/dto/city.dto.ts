import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value,
  );

/** Ville d'un pays (Super Admin). */
export class CreateCityDto {
  @trimmed()
  @IsString({ message: 'Indiquez le nom de la ville.' })
  @MinLength(2, { message: 'Indiquez le nom de la ville.' })
  @MaxLength(60)
  name!: string;

  /** Plus petit = plus haut dans la liste (défaut 100 ; ordre alphabétique à égalité). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class UpdateCityDto extends PartialType(CreateCityDto) {
  /** false : retirée des listes (les profils qui l'ont choisie la gardent). */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

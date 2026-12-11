import { PartialType } from '@nestjs/swagger';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SeriesType } from '../../generated/prisma/client';

export class CreateSeriesDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** SERIES (série de prédications) ou PODCAST */
  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;

  /** Image de couverture (média IMAGE déjà envoyé) */
  @IsOptional()
  @IsUUID()
  coverId?: string;
}

export class UpdateSeriesDto extends PartialType(CreateSeriesDto) {}

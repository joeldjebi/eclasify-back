import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class CueDto {
  /** Début, en secondes (décimales permises) */
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000)
  start!: number;

  /** Fin, en secondes ; après le début */
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000)
  end!: number;

  /** Texte affiché (1 à 200 caractères) */
  @IsString()
  text!: string;
}

export class UpdateSubtitlesDto {
  /** Sous-titres de la piste : temps croissants, 5000 lignes au plus */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => CueDto)
  cues!: CueDto[];
}

export class GenerateSubtitlesDto {
  /** Écraser aussi les pistes relues ou corrigées (EDITED) */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

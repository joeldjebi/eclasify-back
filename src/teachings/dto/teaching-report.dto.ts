import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class ReportTeachingDto {
  /** Motif du signalement (3 à 500 caractères) */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Expliquez brièvement votre signalement.' })
  @MinLength(3, { message: 'Expliquez brièvement votre signalement.' })
  @MaxLength(500)
  reason!: string;
}

import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

/** `?nonEmpty=true` : ne garder que les entrées qui ont au moins un enseignement visible. */
export class NonEmptyQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === '1'
      ? true
      : value === 'false' || value === '0'
        ? false
        : value,
  )
  @IsBoolean({ message: 'nonEmpty : true ou false.' })
  nonEmpty?: boolean;
}

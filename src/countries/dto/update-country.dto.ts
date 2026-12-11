import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateCountryDto } from './create-country.dto';

// Le code ISO à 2 lettres identifie le pays : il ne se modifie pas
export class UpdateCountryDto extends PartialType(
  OmitType(CreateCountryDto, ['iso2'] as const),
) {}

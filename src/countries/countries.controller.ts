import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { CountriesService } from './countries.service';

/** Pays disponibles, pour l'app mobile et le back-office. */
@ApiTags('Pays')
@Public()
@Controller('countries')
export class CountriesController {
  constructor(private readonly countries: CountriesService) {}

  /** Liste des pays actifs et de leurs moyens de paiement actifs. */
  @Get()
  list() {
    return this.countries.listActive();
  }

  /** Un pays actif, par son code ISO à 2 lettres (ex : CI). */
  @Get(':iso2')
  findOne(@Param('iso2') iso2: string) {
    return this.countries.findActive(iso2);
  }
}

import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { AppLanguage } from '../common/i18n/language';
import { Lang } from '../common/i18n/request-language';
import { CountriesService } from './countries.service';

/** Pays disponibles, pour l'app mobile et le back-office. */
@ApiTags('Pays')
@Public()
@Controller('countries')
export class CountriesController {
  constructor(private readonly countries: CountriesService) {}

  /** Liste des pays actifs et de leurs moyens de paiement actifs (`name` traduit). */
  @Get()
  list(@Lang() lang: AppLanguage) {
    return this.countries.listActive(lang);
  }

  /** Un pays actif, par son code ISO à 2 lettres (ex : CI). */
  @Get(':iso2')
  findOne(@Param('iso2') iso2: string, @Lang() lang: AppLanguage) {
    return this.countries.findActive(iso2, lang);
  }
}

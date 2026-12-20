import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { AdminCountriesController } from './admin-countries.controller';
import { CitiesService } from './cities.service';
import {
  CountriesController,
  IdDocumentTypesController,
} from './countries.controller';
import { CountriesService } from './countries.service';

@Module({
  imports: [PaymentsModule],
  controllers: [
    CountriesController,
    IdDocumentTypesController,
    AdminCountriesController,
  ],
  providers: [CountriesService, CitiesService],
})
export class CountriesModule {}

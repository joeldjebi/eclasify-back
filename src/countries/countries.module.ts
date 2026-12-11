import { Module } from '@nestjs/common';
import { AdminCountriesController } from './admin-countries.controller';
import { CountriesController } from './countries.controller';
import { CountriesService } from './countries.service';

@Module({
  controllers: [CountriesController, AdminCountriesController],
  providers: [CountriesService],
})
export class CountriesModule {}

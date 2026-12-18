import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { AdminCountriesController } from './admin-countries.controller';
import { CountriesController } from './countries.controller';
import { CountriesService } from './countries.service';

@Module({
  imports: [PaymentsModule],
  controllers: [CountriesController, AdminCountriesController],
  providers: [CountriesService],
})
export class CountriesModule {}

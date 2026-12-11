import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { DashboardService } from './dashboard.service';
import { SeriesService } from './series.service';
import { TeachingsController } from './teachings.controller';
import { TeachingsService } from './teachings.service';

@Module({
  controllers: [TeachingsController, CatalogController],
  providers: [
    TeachingsService,
    SeriesService,
    CatalogService,
    DashboardService,
  ],
})
export class TeachingsModule {}

import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { DashboardService } from './dashboard.service';
import { SeriesService } from './series.service';
import { TeachingsController } from './teachings.controller';
import { TeachingsService } from './teachings.service';

@Module({
  imports: [MediaModule],
  controllers: [TeachingsController, CatalogController],
  providers: [
    TeachingsService,
    SeriesService,
    CatalogService,
    DashboardService,
  ],
  // Présentation des enseignements, réutilisée par l'historique d'écoute
  exports: [CatalogService],
})
export class TeachingsModule {}

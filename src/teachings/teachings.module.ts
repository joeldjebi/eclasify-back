import { Module } from '@nestjs/common';
import { EngagementModule } from '../engagement/engagement.module';
import { HlsModule } from '../media/hls/hls.module';
import { MediaModule } from '../media/media.module';
import { AudienceService } from './audience.service';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { DashboardService } from './dashboard.service';
import { SeriesDraftsService } from './series-drafts.service';
import { SeriesService } from './series.service';
import { TeachingsController } from './teachings.controller';
import { TeachingsService } from './teachings.service';

@Module({
  imports: [MediaModule, HlsModule, EngagementModule],
  controllers: [TeachingsController, CatalogController],
  providers: [
    TeachingsService,
    SeriesService,
    SeriesDraftsService,
    CatalogService,
    DashboardService,
    AudienceService,
  ],
  // Présentation des enseignements (historique, J'aime, classements, pages Pasteur)
  exports: [CatalogService, EngagementModule],
})
export class TeachingsModule {}

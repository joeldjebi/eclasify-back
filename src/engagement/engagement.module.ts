import { Module } from '@nestjs/common';
import { EngagementMetricsService } from './engagement-metrics.service';
import { QualifiedListensService } from './qualified-listens.service';
import { TeachingCountersService } from './teaching-counters.service';
import { VisitorHasher } from './visitor-hasher';

/** Briques d'engagement partagées : empreintes, écoutes qualifiées, compteurs publics, indicateurs SQL. */
@Module({
  providers: [
    VisitorHasher,
    QualifiedListensService,
    EngagementMetricsService,
    TeachingCountersService,
  ],
  exports: [
    VisitorHasher,
    QualifiedListensService,
    EngagementMetricsService,
    TeachingCountersService,
  ],
})
export class EngagementModule {}

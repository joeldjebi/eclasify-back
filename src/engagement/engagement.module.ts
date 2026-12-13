import { Module } from '@nestjs/common';
import { EngagementMetricsService } from './engagement-metrics.service';
import { QualifiedListensService } from './qualified-listens.service';
import { VisitorHasher } from './visitor-hasher';

/** Briques d'engagement partagées : empreintes, écoutes qualifiées, indicateurs SQL. */
@Module({
  providers: [VisitorHasher, QualifiedListensService, EngagementMetricsService],
  exports: [VisitorHasher, QualifiedListensService, EngagementMetricsService],
})
export class EngagementModule {}

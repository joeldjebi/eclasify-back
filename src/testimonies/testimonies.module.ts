import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { HlsModule } from '../media/hls/hls.module';
import { TeachingsModule } from '../teachings/teachings.module';
import { AdminNeedsController } from './admin-needs.controller';
import { ImpactService } from './impact.service';
import { NeedsAdminService } from './needs-admin.service';
import {
  AdminTestimoniesController,
  TestimoniesController,
} from './testimonies.controller';
import { TestimoniesService } from './testimonies.service';
import { TestimonyAccess } from './testimony-access';
import { TestimonyEligibilityService } from './testimony-eligibility.service';
import { TestimonyMediaService } from './testimony-media.service';
import { TestimonyModerationService } from './testimony-moderation.service';

/** « Ce message m'a aidé », témoignages validés par l'église et « Pour ce que vous vivez ». */
@Module({
  imports: [TeachingsModule, HlsModule, MediaModule],
  controllers: [
    TestimoniesController,
    AdminTestimoniesController,
    AdminNeedsController,
  ],
  providers: [
    TestimonyAccess,
    TestimonyEligibilityService,
    TestimonyMediaService,
    ImpactService,
    TestimoniesService,
    TestimonyModerationService,
    NeedsAdminService,
  ],
  // Notes vocales et vidéos : aussi jointes aux témoignages d'exaucement (module Prière)
  exports: [TestimonyMediaService],
})
export class TestimoniesModule {}

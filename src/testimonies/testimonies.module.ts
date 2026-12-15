import { Module } from '@nestjs/common';
import { TeachingsModule } from '../teachings/teachings.module';
import { ImpactService } from './impact.service';
import {
  AdminTestimoniesController,
  TestimoniesController,
} from './testimonies.controller';
import { TestimoniesService } from './testimonies.service';
import { TestimonyAccess } from './testimony-access';
import { TestimonyModerationService } from './testimony-moderation.service';

/** « Ce message m'a aidé », témoignages validés par l'église et « Pour ce que vous vivez ». */
@Module({
  imports: [TeachingsModule],
  controllers: [TestimoniesController, AdminTestimoniesController],
  providers: [
    TestimonyAccess,
    ImpactService,
    TestimoniesService,
    TestimonyModerationService,
  ],
})
export class TestimoniesModule {}

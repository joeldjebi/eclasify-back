import { Module } from '@nestjs/common';
import { HlsModule } from '../media/hls/hls.module';
import { DUBBING_ENGINE, FfmpegDubbingEngine } from './dubbing-engine';
import { DubbingController } from './dubbing.controller';
import { DubbingService } from './dubbing.service';

/** Doublage humain. Moteur remplaçable (tests : faux moteur, jamais d'ffmpeg ni de stockage réel). */
@Module({
  imports: [HlsModule],
  controllers: [DubbingController],
  providers: [
    DubbingService,
    { provide: DUBBING_ENGINE, useClass: FfmpegDubbingEngine },
  ],
  exports: [DubbingService],
})
export class DubbingModule {}

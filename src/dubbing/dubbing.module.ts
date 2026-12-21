import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { HlsModule } from '../media/hls/hls.module';
import { AI_VOICE_ENGINE, KokoroVoiceEngine } from './ai-voice';
import { DUBBING_ENGINE, FfmpegDubbingEngine } from './dubbing-engine';
import { DubbingController } from './dubbing.controller';
import { DubbingService } from './dubbing.service';

/** Doublage humain et automatique. Moteurs remplaçables (tests : faux moteur, jamais d'ffmpeg ni de stockage réel). */
@Module({
  imports: [HlsModule],
  controllers: [DubbingController],
  providers: [
    DubbingService,
    { provide: DUBBING_ENGINE, useClass: FfmpegDubbingEngine },
    {
      provide: AI_VOICE_ENGINE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new KokoroVoiceEngine(config),
    },
  ],
  exports: [DubbingService],
})
export class DubbingModule {}

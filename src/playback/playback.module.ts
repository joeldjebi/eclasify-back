import { Module } from '@nestjs/common';
import { TeachingsModule } from '../teachings/teachings.module';
import { PlaybackController } from './playback.controller';
import { PlaybackService } from './playback.service';

/** Reprise de lecture et historique « Récents » des fidèles connectés. */
@Module({
  imports: [TeachingsModule],
  controllers: [PlaybackController],
  providers: [PlaybackService],
})
export class PlaybackModule {}

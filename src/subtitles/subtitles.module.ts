import { Module } from '@nestjs/common';
import { SubtitlesController } from './subtitles.controller';
import { SubtitlesService } from './subtitles.service';
import {
  ClaudeSubtitleTranslator,
  SUBTITLE_TRANSLATOR,
} from './subtitle-translator';
import { TRANSCRIPTION_ENGINE, WhisperCliEngine } from './transcription-engine';

/** Sous-titres automatiques. Moteurs remplaçables (tests : faux moteurs, jamais de whisper ni d'API réelle). */
@Module({
  controllers: [SubtitlesController],
  providers: [
    SubtitlesService,
    { provide: TRANSCRIPTION_ENGINE, useClass: WhisperCliEngine },
    { provide: SUBTITLE_TRANSLATOR, useClass: ClaudeSubtitleTranslator },
  ],
  exports: [SubtitlesService],
})
export class SubtitlesModule {}

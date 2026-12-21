import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.validation';
import { LocalSubtitleTranslator } from './local-translator';
import { SubtitlesController } from './subtitles.controller';
import { SubtitlesService } from './subtitles.service';
import {
  ClaudeSubtitleTranslator,
  SUBTITLE_TRANSLATOR,
  SubtitleTranslator,
} from './subtitle-translator';
import { TRANSCRIPTION_ENGINE, WhisperCliEngine } from './transcription-engine';

/** Aucune traduction : seule la langue parlée est sous-titrée. */
const NO_TRANSLATOR: SubtitleTranslator = {
  isAvailable: () => false,
  translate: () => Promise.reject(new Error('Traduction désactivée.')),
};

/**
 * Traducteur choisi par SUBTITLES_TRANSLATOR : `auto` = Claude si une clé est configurée, sinon le
 * traducteur local gratuit (Argos Translate sur le serveur).
 */
export function createSubtitleTranslator(
  config: ConfigService<Env, true>,
): SubtitleTranslator {
  const mode = config.get('SUBTITLES_TRANSLATOR', { infer: true }) ?? 'auto';
  if (mode === 'none') return NO_TRANSLATOR;
  if (mode === 'claude') return new ClaudeSubtitleTranslator(config);
  if (mode === 'local') return new LocalSubtitleTranslator(config);
  return config.get('ANTHROPIC_API_KEY', { infer: true })
    ? new ClaudeSubtitleTranslator(config)
    : new LocalSubtitleTranslator(config);
}

/** Sous-titres automatiques. Moteurs remplaçables (tests : faux moteurs, jamais de whisper ni d'API réelle). */
@Module({
  controllers: [SubtitlesController],
  providers: [
    SubtitlesService,
    { provide: TRANSCRIPTION_ENGINE, useClass: WhisperCliEngine },
    {
      provide: SUBTITLE_TRANSLATOR,
      inject: [ConfigService],
      useFactory: createSubtitleTranslator,
    },
  ],
  exports: [SubtitlesService],
})
export class SubtitlesModule {}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Env } from '../config/env.validation';
import {
  runLowPriority,
  runLowPriorityCommand,
} from '../media/hls/ffmpeg-runner';
import { SubtitleError } from './subtitle-error';
import { Cue, parseWhisperJson, SubtitleLanguage } from './subtitle-rules';

/** Transcription de la parole : whisper.cpp en production, un faux moteur dans les tests. */
export interface TranscriptionEngine {
  /** Binaire et modèle présents ? (sans erreur : la fonction est simplement indisponible sinon) */
  isAvailable(): boolean;
  /** Sous-titres d'un fichier audio ou vidéo, dans la langue parlée. */
  transcribe(
    inputPath: string,
    language: SubtitleLanguage,
    durationSec: number | null,
  ): Promise<Cue[]>;
}

export const TRANSCRIPTION_ENGINE = Symbol('TRANSCRIPTION_ENGINE');

const TRANSCRIBE_TIMEOUT_MS = 12 * 3600 * 1000;

/** whisper-cli (whisper.cpp) en ligne de commande, lancé en priorité basse comme ffmpeg. */
@Injectable()
export class WhisperCliEngine implements TranscriptionEngine {
  private readonly logger = new Logger(WhisperCliEngine.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get bin() {
    return this.config.get('WHISPER_BIN', { infer: true });
  }
  private get model() {
    return this.config.get('WHISPER_MODEL', { infer: true });
  }

  /** Détection de parole si son modèle est présent (sinon transcription de tout le son). */
  vadArgs(): string[] {
    const vad = this.config.get('WHISPER_VAD_MODEL', { infer: true });
    return vad && existsSync(vad) ? ['--vad', '-vm', vad] : [];
  }

  /** Défaut : la moitié des cœurs. */
  get threads(): number {
    return (
      this.config.get('WHISPER_THREADS', { infer: true }) ??
      Math.max(1, Math.floor(cpus().length / 2))
    );
  }

  isAvailable(): boolean {
    const { bin, model } = this;
    return Boolean(bin && model && existsSync(bin) && existsSync(model));
  }

  async transcribe(
    inputPath: string,
    language: SubtitleLanguage,
    durationSec: number | null,
  ): Promise<Cue[]> {
    if (!this.isAvailable()) {
      throw new SubtitleError(
        'La transcription n’est pas installée sur le serveur.',
        false,
      );
    }
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-whisper-'));
    try {
      const wav = join(dir, 'audio.wav');
      try {
        await runLowPriority('ffmpeg', [
          '-y',
          '-v',
          'error',
          '-i',
          inputPath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'pcm_s16le',
          wav,
        ]);
      } catch (error) {
        this.logger.warn(`ffmpeg (WAV) : ${String(error).slice(0, 300)}`);
        throw new SubtitleError('Le son du message n’a pas pu être extrait.');
      }
      const out = join(dir, 'out');
      try {
        await runLowPriorityCommand(
          this.bin as string,
          [
            '-m',
            this.model as string,
            '-f',
            wav,
            '-l',
            language,
            '-t',
            String(this.threads),
            '-oj',
            '-of',
            out,
            '-np',
            ...this.vadArgs(),
          ],
          { timeoutMs: TRANSCRIBE_TIMEOUT_MS },
        );
      } catch (error) {
        this.logger.warn(`whisper-cli : ${String(error).slice(0, 500)}`);
        throw new SubtitleError('La transcription a échoué.');
      }
      let json: string;
      try {
        json = await readFile(`${out}.json`, 'utf8');
      } catch {
        throw new SubtitleError('La transcription n’a produit aucun résultat.');
      }
      const cues = parseWhisperJson(json, durationSec ?? undefined);
      if (cues.length === 0) {
        throw new SubtitleError('Aucune parole n’a été reconnue.', false);
      }
      return cues;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

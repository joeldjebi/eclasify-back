import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Env } from '../config/env.validation';
import { runLowPriority } from '../media/hls/ffmpeg-runner';
import { Cue } from '../subtitles/subtitle-rules';
import {
  AiVoice,
  placeClips,
  sentencesFromCues,
  timingReport,
  VOICE_SPECS,
} from './ai-voice-rules';
import { DubbingError } from './dubbing-error';
import { DubLanguage } from './dubbing-rules';

/** Script Python appelé (dans le dépôt, à côté de l'API déployée). */
export const KOKORO_SCRIPT = join(
  process.cwd(),
  'scripts',
  'dubbing',
  'kokoro_tts.py',
);

/** Sortie du script : PCM 16 bits mono 24 kHz. */
export const TTS_SAMPLE_RATE = 24000;
const BYTES_PER_SECOND = TTS_SAMPLE_RATE * 2;
/** Phrases par appel du script (le modèle est chargé à chaque appel). */
const CHUNK = 150;
const TIMEOUT_MS = 4 * 3600 * 1000;

export interface AiVoiceInput {
  cues: Cue[];
  language: DubLanguage;
  voice: AiVoice;
  /** Durée exacte du message (la voix est complétée de silence jusque-là) */
  totalSec: number;
  /** Dossier de travail (supprimé par l'appelant) */
  dir: string;
  /** Son d'origine (playlist HLS locale ou fichier), mis en fond très bas ; null : voix seule */
  background: string | null;
}

export interface AiVoiceResult {
  /** Voix complète (WAV), prête pour le calage et l'encodage HLS du doublage */
  file: string;
  sentences: number;
  /** Part de phrases accélérées (voix pressée) */
  fastShare: number;
}

/** Fabrique la voix doublée d'un message ; remplacé par un faux moteur dans les tests. */
export interface AiVoiceEngine {
  isAvailable(): boolean;
  build(input: AiVoiceInput): Promise<AiVoiceResult>;
}

export const AI_VOICE_ENGINE = Symbol('AI_VOICE_ENGINE');

/** Lance le script : JSON en entrée standard, JSON en sortie standard. */
export type TtsRunner = (
  input: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * Voix de synthèse gratuite sur le serveur (Kokoro, voir scripts/dubbing/kokoro_tts.py) : les sous-titres
 * traduits sont lus phrase par phrase, chaque phrase est placée au moment où l'orateur la dit, puis la
 * voix est assemblée sur toute la durée du message, avec le son d'origine en fond si demandé.
 */
@Injectable()
export class KokoroVoiceEngine implements AiVoiceEngine {
  private readonly logger = new Logger(KokoroVoiceEngine.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly runner?: TtsRunner,
  ) {}

  private get python() {
    return this.config.get('KOKORO_PYTHON', { infer: true });
  }

  private get models() {
    return this.config.get('KOKORO_MODELS_DIR', { infer: true });
  }

  isAvailable(): boolean {
    if (this.runner) return true;
    const { python, models } = this;
    return Boolean(
      python &&
      models &&
      existsSync(python) &&
      existsSync(join(models, 'kokoro-v1.0.onnx')) &&
      existsSync(join(models, 'voices-v1.0.bin')) &&
      existsSync(KOKORO_SCRIPT),
    );
  }

  async build(input: AiVoiceInput): Promise<AiVoiceResult> {
    if (!this.isAvailable()) {
      throw new DubbingError(
        'La voix de synthèse n’est pas installée sur le serveur.',
        false,
      );
    }
    const sentences = sentencesFromCues(input.cues);
    if (sentences.length === 0) {
      throw new DubbingError(
        'Les sous-titres de cette langue sont vides : rien à lire.',
        false,
      );
    }
    const spec = VOICE_SPECS[input.language][input.voice];
    const ttsDir = join(input.dir, 'tts');
    await mkdir(ttsDir, { recursive: true });

    // 1. Synthèse, par lots
    const clips: { file: string | null; seconds: number }[] = [];
    for (let k = 0; k < sentences.length; k += CHUNK) {
      const part = sentences.slice(k, k + CHUNK);
      const out = join(ttsDir, String(k));
      await mkdir(out, { recursive: true });
      clips.push(
        ...(await this.call(
          JSON.stringify({
            lang: spec.lang,
            voices: spec.voices,
            speed: spec.speed,
            out,
            texts: part.map((s) => s.text),
          }),
          part.length,
        )),
      );
    }

    // 2. Placement sur le temps du message, accélération des phrases trop longues
    const placed = placeClips(
      sentences.map((s, i) => ({ start: s.start, seconds: clips[i].seconds })),
      input.totalSec,
    );
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      if (!clip.file || placed[i].tempo <= 1) continue;
      const faster = `${clip.file}.fast.pcm`;
      await runLowPriority('ffmpeg', [
        '-y',
        '-v',
        'error',
        ...rawInput(clip.file),
        '-filter:a',
        `atempo=${placed[i].tempo}`,
        ...rawOutput(faster),
      ]);
      clip.file = faster;
    }

    // 3. Assemblage : silence, phrase, silence… jusqu'à la fin du message
    const voice = join(input.dir, 'voice.pcm');
    await assemble(
      voice,
      clips.map((c, i) => ({ file: c.file, at: placed[i].at })),
      input.totalSec,
    );

    // 4. WAV final, avec le son d'origine en fond (musique, ambiance de l'église) si demandé
    const file = join(input.dir, 'voice.wav');
    const volume = this.config.get('DUBBING_AI_BACKGROUND_VOLUME', {
      infer: true,
    });
    const args = ['-y', '-v', 'error', '-nostats', ...rawInput(voice)];
    if (input.background && volume > 0) {
      args.push(
        '-i',
        input.background,
        '-filter_complex',
        `[1:a:0]aresample=${TTS_SAMPLE_RATE},aformat=channel_layouts=mono,volume=${volume}[bg];` +
          `[0:a][bg]amix=inputs=2:duration=first:normalize=0[out]`,
        '-map',
        '[out]',
      );
    }
    args.push('-c:a', 'pcm_s16le', '-ar', String(TTS_SAMPLE_RATE), file);
    await runLowPriority('ffmpeg', args);

    const report = timingReport(sentences, placed);
    return { file, sentences: sentences.length, fastShare: report.fastShare };
  }

  private async call(
    input: string,
    expected: number,
  ): Promise<{ file: string | null; seconds: number }[]> {
    let res: { code: number; stdout: string; stderr: string };
    try {
      res = await (this.runner ?? this.run.bind(this))(input);
    } catch (error) {
      this.logger.warn(`kokoro : ${String(error).slice(0, 300)}`);
      throw new DubbingError('La voix de synthèse a échoué.');
    }
    if (res.code === 3) {
      throw new DubbingError(
        'La voix de synthèse n’est pas installée sur le serveur.',
        false,
      );
    }
    if (res.code !== 0) {
      this.logger.warn(
        `kokoro (code ${res.code}) : ${res.stderr.slice(0, 500)}`,
      );
      throw new DubbingError('La voix de synthèse a échoué.');
    }
    let items: unknown;
    try {
      items = (JSON.parse(res.stdout) as { items?: unknown }).items;
    } catch {
      throw new DubbingError('La voix de synthèse n’est pas lisible.');
    }
    if (
      !Array.isArray(items) ||
      items.length !== expected ||
      !items.every(
        (it: { file?: unknown; seconds?: unknown }) =>
          (it.file === null || typeof it.file === 'string') &&
          typeof it.seconds === 'number',
      )
    ) {
      throw new DubbingError('La voix de synthèse n’est pas lisible.');
    }
    return items as { file: string | null; seconds: number }[];
  }

  /** Python isolé (-I), en priorité basse, sans les variables de l'API. */
  private run(input: string) {
    const tmpDir = this.config.get('KOKORO_TMPDIR', { infer: true });
    return new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          'nice',
          ['-n', '19', this.python as string, '-I', KOKORO_SCRIPT],
          {
            env: {
              PATH: process.env.PATH ?? '/usr/bin:/bin',
              HOME: tmpdir(),
              KOKORO_MODELS_DIR: this.models as string,
              // Dossier où espeak-ng peut être chargé (/tmp du serveur monté « noexec »)
              ...(tmpDir ? { KOKORO_TMPDIR: tmpDir, TMPDIR: tmpDir } : {}),
              KOKORO_THREADS: String(
                this.config.get('KOKORO_THREADS', { infer: true }),
              ),
            },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
        child.stdout
          .setEncoding('utf8')
          .on('data', (d: string) => (stdout += d));
        child.stderr.setEncoding('utf8').on('data', (d: string) => {
          if (stderr.length < 20_000) stderr += d;
        });
        child.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? -1, stdout, stderr });
        });
        child.stdin.end(input, 'utf8');
      },
    );
  }
}

const rawInput = (file: string) => [
  '-f',
  's16le',
  '-ar',
  String(TTS_SAMPLE_RATE),
  '-ac',
  '1',
  '-i',
  file,
];

const rawOutput = (file: string) => [
  '-f',
  's16le',
  '-ar',
  String(TTS_SAMPLE_RATE),
  '-ac',
  '1',
  file,
];

/**
 * Écrit la voix complète en flux (sans tout garder en mémoire) : silence jusqu'au début de chaque
 * phrase, la phrase, puis silence jusqu'à la fin du message.
 */
export async function assemble(
  output: string,
  clips: { file: string | null; at: number }[],
  totalSec: number,
): Promise<void> {
  const out = createWriteStream(output);
  const write = (chunk: Buffer) =>
    new Promise<void>((resolve, reject) => {
      out.write(chunk, (error) => (error ? reject(error) : resolve()));
    });
  const silence = async (bytes: number) => {
    const block = Buffer.alloc(Math.min(bytes, BYTES_PER_SECOND * 10));
    for (let left = bytes; left > 0; left -= block.length) {
      await write(left >= block.length ? block : block.subarray(0, left));
    }
  };
  const align = (seconds: number) =>
    Math.max(0, Math.round(seconds * TTS_SAMPLE_RATE)) * 2;
  let cursor = 0;
  try {
    for (const clip of clips) {
      if (!clip.file) continue;
      const at = align(clip.at);
      if (at > cursor) {
        await silence(at - cursor);
        cursor = at;
      }
      for await (const chunk of createReadStream(clip.file)) {
        await write(chunk as Buffer);
      }
      cursor += (await stat(clip.file)).size;
    }
    const end = align(totalSec);
    if (end > cursor) await silence(end - cursor);
  } finally {
    await new Promise<void>((resolve, reject) =>
      out.end((error?: Error | null) => (error ? reject(error) : resolve())),
    );
  }
}

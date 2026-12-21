import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Env } from '../config/env.validation';
import { SubtitleError } from './subtitle-error';
import {
  Cue,
  distributeSentence,
  groupSentences,
  SubtitleLanguage,
} from './subtitle-rules';
import { SubtitleTranslator } from './subtitle-translator';

/** Script Python appelé (dans le dépôt, à côté de l'API déployée). */
export const ARGOS_SCRIPT = join(
  process.cwd(),
  'scripts',
  'subtitles',
  'argos_translate.py',
);

/** Phrases envoyées par appel (le modèle est chargé à chaque appel : des lots assez gros). */
const CHUNK = 400;
const TIMEOUT_MS = 2 * 3600 * 1000;

/** Lance le script : JSON en entrée standard, JSON en sortie standard ; remplacé dans les tests. */
export type ScriptRunner = (
  input: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * Traduction fr ↔ en gratuite, sur le serveur : modèles Argos Translate (OPUS-MT, libres) lancés avec
 * CTranslate2 et SentencePiece (sans PyTorch), en priorité basse comme whisper. Les sous-titres sont regroupés en phrases entières avant la
 * traduction, puis la traduction est répartie sur les temps d'origine.
 */
@Injectable()
export class LocalSubtitleTranslator implements SubtitleTranslator {
  private readonly logger = new Logger(LocalSubtitleTranslator.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly runner?: ScriptRunner,
  ) {}

  private get python() {
    return this.config.get('ARGOS_PYTHON', { infer: true });
  }

  private get packages() {
    return this.config.get('ARGOS_PACKAGES_DIR', { infer: true });
  }

  isAvailable(): boolean {
    if (this.runner) return true;
    const { python, packages } = this;
    return Boolean(
      python &&
      packages &&
      existsSync(python) &&
      existsSync(packages) &&
      existsSync(ARGOS_SCRIPT),
    );
  }

  async translate(
    cues: Cue[],
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<Cue[]> {
    if (!this.isAvailable()) {
      throw new SubtitleError(
        'La traduction n’est pas installée sur le serveur.',
        false,
      );
    }
    const groups = groupSentences(cues);
    const sentences = groups.map((g) =>
      g
        .map((i) => cues[i].text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    const translated: string[] = [];
    for (let k = 0; k < sentences.length; k += CHUNK) {
      translated.push(
        ...(await this.call(sentences.slice(k, k + CHUNK), from, to)),
      );
    }
    const out = groups.flatMap((g, k) =>
      distributeSentence(
        g.map((i) => cues[i]),
        translated[k] ?? '',
      ),
    );
    if (out.length === 0) throw new SubtitleError('La traduction est vide.');
    return out;
  }

  private async call(
    texts: string[],
    from: SubtitleLanguage,
    to: SubtitleLanguage,
  ): Promise<string[]> {
    const input = JSON.stringify({ from, to, texts });
    let res: { code: number; stdout: string; stderr: string };
    try {
      res = await (this.runner ?? this.run.bind(this))(input);
    } catch (error) {
      this.logger.warn(`argos : ${String(error).slice(0, 300)}`);
      throw new SubtitleError('La traduction a échoué.');
    }
    if (res.code === 3) {
      throw new SubtitleError(
        'La traduction de cette langue n’est pas installée sur le serveur.',
        false,
      );
    }
    if (res.code !== 0) {
      this.logger.warn(
        `argos (code ${res.code}) : ${res.stderr.slice(0, 500)}`,
      );
      throw new SubtitleError('La traduction a échoué.');
    }
    let parsed: unknown;
    try {
      parsed = (JSON.parse(res.stdout) as { texts?: unknown }).texts;
    } catch {
      throw new SubtitleError('La traduction n’est pas lisible.');
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== texts.length ||
      !parsed.every((t) => typeof t === 'string')
    ) {
      throw new SubtitleError('La traduction n’est pas lisible.');
    }
    return parsed;
  }

  /** Python isolé (-I), en priorité basse, sans accès au réseau ni aux variables de l'API. */
  private run(input: string) {
    return new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          'nice',
          ['-n', '19', this.python as string, '-I', ARGOS_SCRIPT],
          {
            env: {
              PATH: process.env.PATH ?? '/usr/bin:/bin',
              HOME: tmpdir(),
              ARGOS_PACKAGES_DIR: this.packages as string,
              ARGOS_THREADS: '4',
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

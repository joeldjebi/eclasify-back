import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const exec = promisify(execFile);

const IONICE = ['/usr/bin/ionice', '/bin/ionice'].find((p) => existsSync(p));

/**
 * Lance ffmpeg / ffprobe avec une priorité basse (le serveur héberge d'autres projets) :
 * `nice -n 19`, et `ionice -c3` (disque, seulement quand rien d'autre n'en a besoin) sous Linux.
 */
export async function runLowPriority(
  bin: 'ffmpeg' | 'ffprobe',
  args: string[],
  options: { timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return runLowPriorityCommand(bin, args, options);
}

/** Même priorité basse pour un autre programme (ex : whisper-cli). */
export async function runLowPriorityCommand(
  bin: string,
  args: string[],
  options: { timeoutMs?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const prefix = ['-n', '19'];
  const [cmd, cmdArgs] = IONICE
    ? ['nice', [...prefix, IONICE, '-c3', bin, ...args]]
    : ['nice', [...prefix, bin, ...args]];
  return exec(cmd, cmdArgs, {
    maxBuffer: 20 * 1024 * 1024,
    timeout: options.timeoutMs ?? 8 * 3600 * 1000,
    killSignal: 'SIGKILL',
  });
}

let encoders: Promise<string> | undefined;

/** Encodeurs disponibles dans l'ffmpeg du serveur (lu une seule fois). */
export function ffmpegEncoders(): Promise<string> {
  encoders ??= exec('ffmpeg', ['-hide_banner', '-encoders']).then(
    (r) => r.stdout,
    () => '',
  );
  return encoders;
}

/** L'ffmpeg du serveur sait-il encoder en HE-AAC ? (seulement via libfdk_aac, absent des paquets Ubuntu) */
export async function hasFdkAac(): Promise<boolean> {
  return /\blibfdk_aac\b/.test(await ffmpegEncoders());
}

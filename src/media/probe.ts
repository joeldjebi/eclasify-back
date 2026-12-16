import { runLowPriority } from './hls/ffmpeg-runner';

/**
 * Durée d'un fichier audio ou vidéo, en secondes. ffprobe la lit dans l'en-tête ; les WebM
 * enregistrés par un navigateur (MediaRecorder) n'en ont pas : on décode alors le fichier
 * (ffmpeg -f null) et on lit le temps atteint. NaN si le fichier est illisible.
 */
export async function probeDurationSec(path: string): Promise<number> {
  try {
    const { stdout } = await runLowPriority('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      path,
    ]);
    const value = Number(stdout.trim());
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    return NaN;
  }
  try {
    const { stderr } = await runLowPriority(
      'ffmpeg',
      ['-v', 'info', '-i', path, '-f', 'null', '-'],
      { timeoutMs: 120_000 },
    );
    const times = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
    const last = times[times.length - 1];
    if (!last) return NaN;
    return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  } catch {
    return NaN;
  }
}

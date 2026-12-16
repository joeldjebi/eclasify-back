import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_LOCK_PATH = join(
  tmpdir(),
  'eclesify-media-conversion.lock',
);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Une seule conversion à la fois sur la machine, même entre l'API et le script de rattrapage
 * lancé à la main : verrou par fichier (créé en exclusif, avec le PID). Un verrou laissé par un
 * processus mort est repris automatiquement.
 */
export async function withConversionLock<T>(
  fn: () => Promise<T>,
  lockPath: string = DEFAULT_LOCK_PATH,
  pollMs = 2000,
): Promise<T> {
  await mkdir(dirname(lockPath), { recursive: true });
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = Number(await readFile(lockPath, 'utf8').catch(() => '0'));
      if (owner > 0 && owner !== process.pid && !isAlive(owner)) {
        await rm(lockPath, { force: true });
        continue;
      }
      await sleep(pollMs);
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockPath, { force: true });
  }
}

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Importé en premier par image-cache.e2e-spec.ts : la configuration est lue au chargement de l'application
export const imageCacheTestDir = mkdtempSync(
  join(tmpdir(), 'eclesify-image-cache-test-'),
);
process.env.IMAGE_CACHE = 'on';
process.env.IMAGE_CACHE_PATH = join(imageCacheTestDir, 'cache');

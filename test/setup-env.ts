import 'dotenv/config';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Les tests e2e utilisent la base de test, jamais la base de développement
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
// et un dossier de stockage temporaire
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_PATH = join(tmpdir(), 'eclesify-test-storage');
// Classements recalculés à chaque requête (pas de cache entre deux étapes d'un test)
process.env.RANKINGS_CACHE_TTL_SEC = '0';

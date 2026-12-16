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
// HLS désactivé par défaut dans les tests (conversions plus lourdes) ; test/hls.e2e-spec.ts l'active
process.env.HLS_ENABLED = 'false';
// Verrou de conversion propre aux tests (ne gêne pas une API de développement qui convertirait en même temps)
process.env.MEDIA_LOCK_PATH = join(tmpdir(), 'eclesify-test-conversion.lock');
// File des campagnes e-mail : arrêtée par défaut (test/communications.e2e-spec.ts l'active),
// pour qu'une application de test n'envoie pas les campagnes d'une autre
process.env.MAIL_CAMPAIGN_WORKER = 'false';

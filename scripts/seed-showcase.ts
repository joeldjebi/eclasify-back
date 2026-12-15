/**
 * Contenus de démonstration (« vitrine ») pour un ministère existant, en production :
 * un podcast, une série et des messages seuls, publiés par l'API comme le ferait un pasteur.
 *
 * Le dossier des médias contient `manifest.json` (titres, descriptions, références, fichiers),
 * les audios / vidéos (`media/`) et les pochettes JPEG (`pochettes/`).
 *
 * Usage (sur le serveur, depuis le dossier de l'API) :
 *   npx tsx scripts/seed-showcase.ts <dossier des médias> "<nom exact du ministère>" [--api=URL] [--dry-run]
 *
 * Fonctionnement :
 *  1. lit `.env` (base de données, JWT_ACCESS_SECRET, PORT) ;
 *  2. trouve le ministère par son nom exact, sa branche principale et son propriétaire
 *     (ou, à défaut, un administrateur de l'organisation) ;
 *  3. fabrique un jeton d'accès pour cette personne (jamais affiché) ;
 *  4. appelle l'API locale : envoi des pochettes et des médias, attente du traitement,
 *     création du podcast / de la série, des épisodes et des messages seuls, publication.
 *
 * Rejouable : une collection déjà présente sous le même titre est complétée avec ses
 * épisodes manquants ; un épisode ou un message seul déjà présent sous le même titre est ignoré
 * (un brouillon resté en route est simplement publié).
 * --dry-run : vérifie le manifest, les fichiers et le ministère, sans rien créer.
 */
import 'dotenv/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Client } from 'pg';

// ── Manifest ─────────────────────────────────────────────

type MediaKindName = 'AUDIO' | 'VIDEO';

interface ManifestTeaching {
  title: string;
  description: string;
  bibleReferences: string[];
  kind: MediaKindName;
  /** Chemin relatif au dossier des médias */
  file: string;
  cover: string;
}

interface ManifestEpisode extends ManifestTeaching {
  episodeNumber: number;
}

interface ManifestCollection {
  key: string;
  type: 'PODCAST' | 'SERIES';
  title: string;
  description: string;
  cover: string;
  episodes: ManifestEpisode[];
}

interface Manifest {
  collections: ManifestCollection[];
  messages: (ManifestTeaching & { key: string })[];
}

// ── Réponses de l'API (champs utiles seulement) ──────────

interface ApiMedia {
  id: string;
  status: 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';
  error?: string | null;
}

interface ApiSeries {
  id: string;
  title: string;
  type: string;
  coverUrl?: string | null;
  coverSource?: string | null;
}

interface ApiTeaching {
  id: string;
  title: string;
  status: string;
  episodeNumber: number | null;
  media: { id: string; status: string } | null;
}

// ── Paramètres ───────────────────────────────────────────

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const option = (name: string) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const DRY_RUN = args.includes('--dry-run');
const [dir, orgName] = positional;

if (!dir || !orgName) {
  console.error(
    'Usage : npx tsx scripts/seed-showcase.ts <dossier des médias> "<nom exact du ministère>" [--api=URL] [--dry-run]',
  );
  process.exit(1);
}

const API =
  option('api') ?? `http://127.0.0.1:${process.env.PORT ?? '3000'}/api/v1`;

/** Délai maximal de traitement d'un média (la compression vidéo peut être longue). */
const PROCESSING_TIMEOUT_MS = 45 * 60_000;

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

// ── Journal et résumé ────────────────────────────────────

const summary: string[] = [];
const log = (line: string) => console.log(line);
const note = (line: string) => {
  summary.push(line);
  log(line);
};

// ── Ministère, branche principale et compte qui publie ───

interface Target {
  orgId: string;
  orgName: string;
  branchId: string;
  branchName: string;
  userId: string;
  userLabel: string;
  userRole: string;
}

async function findTarget(): Promise<Target> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error('DATABASE_URL absent du fichier .env.');
  const db = new Client({ connectionString });
  await db.connect();
  try {
    const orgs = await db.query<{
      id: string;
      name: string;
      verification_status: string;
      created_by_id: string | null;
    }>(
      'SELECT id, name, verification_status, created_by_id FROM organizations WHERE name = $1',
      [orgName],
    );
    if (orgs.rowCount === 0) {
      throw new Error(`Aucun ministère nommé exactement « ${orgName} ».`);
    }
    if (orgs.rows.length > 1) {
      throw new Error(
        `${orgs.rows.length} ministères portent le nom « ${orgName} » : ` +
          `${orgs.rows.map((o) => o.id).join(', ')}. Arrêt, par prudence.`,
      );
    }
    const org = orgs.rows[0];
    if (org.verification_status !== 'VERIFIED') {
      throw new Error(
        `Le ministère « ${orgName} » n'est pas vérifié (${org.verification_status}) : la publication serait refusée.`,
      );
    }

    // Branche principale : l'église mère active (sans parent), la plus ancienne
    const branches = await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM branches
        WHERE organization_id = $1 AND parent_id IS NULL AND is_active
        ORDER BY created_at ASC LIMIT 1`,
      [org.id],
    );
    if (branches.rows.length === 0) {
      throw new Error(
        `Le ministère « ${orgName} » n'a pas de branche principale active.`,
      );
    }
    const branch = branches.rows[0];

    // Administrateurs actifs de l'église mère ; le créateur du ministère en priorité
    const admins = await db.query<{
      id: string;
      first_name: string | null;
      last_name: string | null;
    }>(
      `SELECT u.id, u.first_name, u.last_name
         FROM branch_roles r JOIN users u ON u.id = r.user_id
        WHERE r.branch_id = $1 AND r.role = 'ORG_ADMIN' AND u.status = 'ACTIVE'
        ORDER BY (u.id = $2) DESC, r.created_at ASC`,
      [branch.id, org.created_by_id],
    );
    if (admins.rows.length === 0) {
      throw new Error(
        `Aucun administrateur actif sur la branche principale de « ${orgName} ».`,
      );
    }
    const user = admins.rows[0];
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
    return {
      orgId: org.id,
      orgName: org.name,
      branchId: branch.id,
      branchName: branch.name,
      userId: user.id,
      userLabel: name || '(sans nom)',
      userRole:
        user.id === org.created_by_id
          ? 'propriétaire'
          : 'administrateur (le créateur du ministère n’est pas administrateur actif)',
    };
  } finally {
    await db.end();
  }
}

// ── Jeton d'accès (même format que src/auth/token.service.ts) ──

let jwt: JwtService;
let userId = '';

/** Jeton neuf à chaque appel : la durée de vie configurée (JWT_ACCESS_TTL) peut être courte. */
function accessToken(): Promise<string> {
  return jwt.signAsync({ sub: userId });
}

function setupJwt() {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_SECRET absent du fichier .env.');
  // Même configuration que JwtModule (src/auth/auth.module.ts) : HS256 par défaut, durée JWT_ACCESS_TTL
  jwt = new JwtService({
    secret,
    signOptions: {
      expiresIn: (process.env.JWT_ACCESS_TTL ??
        '15m') as JwtSignOptions['expiresIn'],
    },
  });
}

// ── Appels à l'API ───────────────────────────────────────

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Envoie un fichier (AUDIO, VIDEO ou IMAGE) ; pour l'audio et la vidéo, attend le statut READY. */
async function upload(
  t: Target,
  kind: MediaKindName | 'IMAGE',
  relPath: string,
): Promise<string> {
  const path = join(dir, relPath);
  const type = MIME[extname(path).toLowerCase()];
  const form = new FormData();
  form.append('kind', kind);
  form.append(
    'file',
    new Blob([await readFile(path)], { type }),
    basename(path),
  );
  const res = await fetch(`${API}/branches/${t.branchId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}` },
    body: form,
  });
  if (!res.ok) {
    throw new Error(
      `envoi de ${relPath} → ${res.status} ${(await res.text()).slice(0, 500)}`,
    );
  }
  const media = (await res.json()) as ApiMedia;
  if (kind === 'IMAGE') return media.id;

  // Attente de la compression (audio et vidéo)
  const started = Date.now();
  let last = '';
  while (Date.now() - started < PROCESSING_TIMEOUT_MS) {
    const m = await call<ApiMedia>('GET', `/media/${media.id}`);
    if (m.status === 'READY') return media.id;
    if (m.status === 'FAILED') {
      throw new Error(
        `traitement de ${relPath} en échec : ${m.error ?? 'raison inconnue'}`,
      );
    }
    const elapsed = `${Math.round((Date.now() - started) / 1000)} s`;
    if (elapsed !== last)
      process.stdout.write(
        `\r    traitement de ${basename(path)}… ${elapsed}   `,
      );
    last = elapsed;
    await sleep(3000);
  }
  throw new Error(`traitement de ${relPath} trop long (plus de 45 min)`);
}

/** Supprime un média envoyé mais resté inutilisé (création échouée) ; sans effet en cas d'erreur. */
async function discard(mediaId: string | undefined) {
  if (!mediaId) return;
  await call('DELETE', `/media/${mediaId}`).catch(() => undefined);
}

// ── Enseignements (épisodes et messages seuls) ───────────

/** Enseignements existants : ceux d'une série, ou les messages seuls portant ce titre. */
async function existingTeachings(
  t: Target,
  filter: { seriesId: string } | { standaloneTitle: string },
): Promise<ApiTeaching[]> {
  const query =
    'seriesId' in filter
      ? `seriesId=${filter.seriesId}`
      : `noSeries=true&search=${encodeURIComponent(filter.standaloneTitle)}`;
  const items: ApiTeaching[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await call<{ items: ApiTeaching[]; total: number }>(
      'GET',
      `/organizations/${t.orgId}/teachings?${query}&limit=100&page=${page}`,
    );
    items.push(...res.items);
    if (items.length >= res.total || res.items.length === 0) break;
  }
  return items;
}

/** Crée (ou complète) un enseignement puis le publie ; renvoie une ligne de résumé. */
async function ensureTeaching(
  t: Target,
  item: ManifestTeaching,
  existing: ApiTeaching[],
  series?: { id: string; episodeNumber: number },
): Promise<string> {
  const label = series ? `épisode ${series.episodeNumber}` : 'message seul';
  const found = existing.find((e) => e.title === item.title);
  if (found) {
    // Brouillon laissé par une exécution interrompue : on le publie s'il est prêt
    if (found.status === 'DRAFT' && found.media?.status === 'READY') {
      await call('POST', `/teachings/${found.id}/publish`, {});
      return `  ~ ${label} « ${item.title} » : brouillon existant publié (${found.id})`;
    }
    return `  = ${label} « ${item.title} » : déjà présent, ignoré (${found.id}, ${found.status})`;
  }

  if (DRY_RUN)
    return `  · ${label} « ${item.title} » : serait créé (${item.kind})`;

  let mediaId: string | undefined;
  let coverId: string | undefined;
  try {
    coverId = await upload(t, 'IMAGE', item.cover);
    mediaId = await upload(t, item.kind, item.file);
    process.stdout.write('\n');
    const teaching = await call<{ id: string }>(
      'POST',
      `/branches/${t.branchId}/teachings`,
      {
        title: item.title,
        description: item.description,
        bibleReferences: item.bibleReferences,
        mediaId,
        coverId,
        ...(series
          ? { seriesId: series.id, episodeNumber: series.episodeNumber }
          : {}),
      },
    );
    const published = await call<{ status: string }>(
      'POST',
      `/teachings/${teaching.id}/publish`,
      {},
    );
    return `  + ${label} « ${item.title} » (${item.kind === 'AUDIO' ? 'audio' : 'vidéo'}) : ${teaching.id}, ${published.status}`;
  } catch (error) {
    await discard(mediaId);
    await discard(coverId);
    throw error;
  }
}

// ── Collections (podcast et série) ───────────────────────

async function ensureCollection(t: Target, c: ManifestCollection) {
  const kindLabel = c.type === 'PODCAST' ? 'Podcast' : 'Série';
  const fem = c.type === 'PODCAST' ? '' : 'e'; // accord : « créé » / « créée »
  const candidates = await call<ApiSeries[]>(
    'GET',
    `/branches/${t.branchId}/series?type=${c.type}&search=${encodeURIComponent(c.title)}`,
  );
  let series = candidates.find((s) => s.title === c.title && s.type === c.type);

  if (series) {
    note(
      `= ${kindLabel} « ${c.title} » : déjà présent${fem} (${series.id}), complété${fem} si besoin`,
    );
    // Pochette absente (exécution interrompue) : on l'ajoute
    if (series.coverSource !== 'series' && !DRY_RUN) {
      const coverId = await upload(t, 'IMAGE', c.cover);
      await call('PATCH', `/series/${series.id}`, { coverId });
      note(`  ~ pochette ajoutée`);
    }
  } else if (DRY_RUN) {
    note(
      `· ${kindLabel} « ${c.title} » : serait créé${fem} avec ${c.episodes.length} épisodes`,
    );
    for (const e of c.episodes) {
      note(
        `  · épisode ${e.episodeNumber} « ${e.title} » : serait créé (${e.kind})`,
      );
    }
    return;
  } else {
    const coverId = await upload(t, 'IMAGE', c.cover);
    series = await call<ApiSeries>('POST', `/branches/${t.branchId}/series`, {
      title: c.title,
      type: c.type,
      description: c.description,
      coverId,
    });
    note(`+ ${kindLabel} « ${c.title} » créé${fem} : ${series.id}`);
  }

  const existing = await existingTeachings(t, { seriesId: series.id });
  for (const e of [...c.episodes].sort(
    (a, b) => a.episodeNumber - b.episodeNumber,
  )) {
    note(
      await ensureTeaching(t, e, existing, {
        id: series.id,
        episodeNumber: e.episodeNumber,
      }),
    );
  }
}

// ── Vérification du manifest et des fichiers ─────────────

async function loadManifest(): Promise<Manifest> {
  const path = join(dir, 'manifest.json');
  if (!existsSync(path))
    throw new Error(`manifest.json introuvable dans ${dir}`);
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest;
  manifest.messages ??= [];

  const problems: string[] = [];
  const checkFile = async (rel: string) => {
    const p = join(dir, rel);
    if (!existsSync(p)) problems.push(`fichier manquant : ${rel}`);
    else if ((await stat(p)).size === 0) problems.push(`fichier vide : ${rel}`);
    if (!MIME[extname(rel).toLowerCase()])
      problems.push(`extension non prise en charge : ${rel}`);
  };
  const checkTeaching = async (i: ManifestTeaching) => {
    if (i.title.length < 2 || i.title.length > 200)
      problems.push(`titre invalide : ${i.title}`);
    if (i.description.length > 5000)
      problems.push(`description trop longue : ${i.title}`);
    if (
      i.bibleReferences.length > 20 ||
      i.bibleReferences.some((r) => r.length > 80)
    ) {
      problems.push(`références invalides : ${i.title}`);
    }
    await checkFile(i.file);
    await checkFile(i.cover);
  };
  for (const c of manifest.collections) {
    if (c.title.length < 2 || c.title.length > 150)
      problems.push(`titre invalide : ${c.title}`);
    if (c.description.length > 2000)
      problems.push(`description trop longue : ${c.title}`);
    await checkFile(c.cover);
    for (const e of c.episodes) await checkTeaching(e);
  }
  for (const m of manifest.messages) await checkTeaching(m);
  if (problems.length)
    throw new Error(`Manifest incorrect :\n - ${problems.join('\n - ')}`);
  return manifest;
}

// ── Programme principal ──────────────────────────────────

async function main() {
  const manifest = await loadManifest();
  const target = await findTarget();
  userId = target.userId;
  setupJwt();

  log(`Ministère : ${target.orgName} (${target.orgId})`);
  log(`Branche principale : ${target.branchName} (${target.branchId})`);
  log(
    `Publié au nom de : ${target.userLabel}, ${target.userRole} (${target.userId})`,
  );
  log(
    `API : ${API}${DRY_RUN ? '  [essai à blanc : rien ne sera créé]' : ''}\n`,
  );

  // L'API répond-elle, et le jeton est-il accepté ?
  await call('GET', `/branches/${target.branchId}/series`);

  for (const c of manifest.collections) await ensureCollection(target, c);

  for (const m of manifest.messages) {
    const existing = await existingTeachings(target, {
      standaloneTitle: m.title,
    });
    note(await ensureTeaching(target, m, existing));
  }

  console.log('\n──────── Résumé ────────');
  for (const line of summary) console.log(line);
  console.log(
    '\nLégende : + créé, = déjà présent (ignoré), ~ complété, · essai à blanc.',
  );
}

main().catch((e: unknown) => {
  console.error(`\nÉchec : ${e instanceof Error ? e.message : String(e)}`);
  if (summary.length) {
    console.error(
      '\nDéjà fait avant l’échec (relancer le script complète le reste) :',
    );
    for (const line of summary) console.error(line);
  }
  process.exit(1);
});

/**
 * Contenus de TEST « films » pour un ministère existant, en production : un film, un documentaire
 * et un drama de deux épisodes, publiés par l'API comme le ferait le ministère.
 *
 * Les vidéos (mire de test + bip, 1 min) et les images (pochettes 16:9, affiches 2:3) sont
 * fabriquées sur place par ffmpeg : aucun contenu de tiers, droits détenus par Eclesify.
 *
 * Usage (sur le serveur, depuis le dossier de l'API) :
 *   npx tsx scripts/seed-films-test.ts "<nom exact du ministère>" [--no-approve] [--api=URL] [--dry-run]
 *
 * Fonctionnement :
 *  1. lit `.env` (base de données, JWT_ACCESS_SECRET, PORT) ;
 *  2. trouve le ministère (vérifié, de type CHURCH), sa branche principale et un administrateur ;
 *  3. fabrique les fichiers de test dans un dossier temporaire (supprimé à la fin) ;
 *  4. appelle l'API locale : envoi des fichiers, attente du traitement, création du drama et des
 *     trois titres (âge, affiche, droits attestés), publication ;
 *  5. premier film du ministère : validé avec un compte Super Admin (sauf --no-approve, à valider
 *     alors dans la console sa.eclesify.com).
 *
 * Rejouable : un titre ou un drama déjà présent sous le même titre est ignoré (un brouillon resté
 * en route est publié). Pour retirer ces contenus : les archiver depuis pro.eclesify.com.
 */
import 'dotenv/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';

// ── Contenus ─────────────────────────────────────────────

type AgeRating = 'ALL' | 'AGE_12' | 'AGE_16';

interface Item {
  key: string;
  title: string;
  description: string;
  ageRating: AgeRating;
  /** Couleur de l'affiche et de la pochette */
  color: string;
}

const FILM: Item = {
  key: 'film',
  title: '[Test] Film — La lumière dans la nuit',
  description:
    'Contenu de test Eclesify : film de démonstration (mire de test). Sert à vérifier l’affichage des films dans l’application.',
  ageRating: 'ALL',
  color: '0x1f3a5f',
};

const DOCUMENTARY: Item = {
  key: 'documentaire',
  title: '[Test] Documentaire — Sur les routes de la mission',
  description:
    'Contenu de test Eclesify : documentaire de démonstration (mire de test). Sert à vérifier l’affichage des documentaires.',
  ageRating: 'AGE_12',
  color: '0x2f5d3a',
};

const DRAMA = {
  key: 'drama',
  title: '[Test] Drama — La famille Kouassi',
  description:
    'Contenu de test Eclesify : drama de démonstration en deux épisodes (mire de test).',
  ageRating: 'AGE_12' as AgeRating,
  color: '0x5c2d5c',
  episodes: [
    {
      key: 'drama-1',
      title: '[Test] La famille Kouassi — Le retour',
      description: 'Épisode 1 du drama de test.',
      ageRating: 'AGE_12' as AgeRating,
      color: '0x5c2d5c',
    },
    {
      key: 'drama-2',
      title: '[Test] La famille Kouassi — Le pardon',
      description: 'Épisode 2 du drama de test.',
      ageRating: 'AGE_12' as AgeRating,
      color: '0x6e3a2d',
    },
  ],
};

// ── Paramètres ───────────────────────────────────────────

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const option = (name: string) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const DRY_RUN = args.includes('--dry-run');
const APPROVE = !args.includes('--no-approve');
const [orgName] = positional;

if (!orgName) {
  console.error(
    'Usage : npx tsx scripts/seed-films-test.ts "<nom exact du ministère>" [--no-approve] [--api=URL] [--dry-run]',
  );
  process.exit(1);
}

const API =
  option('api') ?? `http://127.0.0.1:${process.env.PORT ?? '3000'}/api/v1`;
const PROCESSING_TIMEOUT_MS = 30 * 60_000;
const VIDEO_SECONDS = 60;

const log = (line: string) => console.log(line);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);

// ── Ministère, branche principale, administrateur, Super Admin ──

interface Target {
  orgId: string;
  branchId: string;
  branchName: string;
  userId: string;
  userLabel: string;
  superAdminId: string | null;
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
      kind: string;
      verification_status: string;
      created_by_id: string | null;
    }>(
      'SELECT id, kind, verification_status, created_by_id FROM organizations WHERE name = $1',
      [orgName],
    );
    if (orgs.rowCount === 0)
      throw new Error(`Aucun ministère nommé exactement « ${orgName} ».`);
    if (orgs.rows.length > 1) {
      throw new Error(
        `${orgs.rows.length} ministères portent le nom « ${orgName} ». Arrêt, par prudence.`,
      );
    }
    const org = orgs.rows[0];
    if (org.kind !== 'CHURCH')
      throw new Error(`« ${orgName} » n'est pas un ministère (${org.kind}).`);
    if (org.verification_status !== 'VERIFIED') {
      throw new Error(
        `« ${orgName} » n'est pas vérifié (${org.verification_status}) : la publication serait refusée.`,
      );
    }
    const branches = await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM branches
        WHERE organization_id = $1 AND parent_id IS NULL AND is_active
        ORDER BY created_at ASC LIMIT 1`,
      [org.id],
    );
    if (branches.rows.length === 0)
      throw new Error(`« ${orgName} » n'a pas de branche principale active.`);
    const branch = branches.rows[0];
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
    if (admins.rows.length === 0)
      throw new Error(
        `Aucun administrateur actif sur la branche principale de « ${orgName} ».`,
      );
    const user = admins.rows[0];
    const supers = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE is_super_admin AND status = 'ACTIVE' ORDER BY created_at ASC LIMIT 1`,
    );
    return {
      orgId: org.id,
      branchId: branch.id,
      branchName: branch.name,
      userId: user.id,
      userLabel:
        [user.first_name, user.last_name].filter(Boolean).join(' ') ||
        '(sans nom)',
      superAdminId: supers.rows[0]?.id ?? null,
    };
  } finally {
    await db.end();
  }
}

// ── Jetons d'accès (même format que src/auth/token.service.ts, jamais affichés) ──

let jwt: JwtService;

function setupJwt() {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_SECRET absent du fichier .env.');
  jwt = new JwtService({
    secret,
    signOptions: {
      expiresIn: (process.env.JWT_ACCESS_TTL ??
        '15m') as JwtSignOptions['expiresIn'],
    },
  });
}

async function call<T>(
  as: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await jwt.signAsync({ sub: as })}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

// ── Fichiers de test (ffmpeg) ────────────────────────────

/** Vidéo 1280×720 d'une minute : mire animée et bip léger. */
async function makeVideo(dir: string, key: string): Promise<string> {
  const out = join(dir, `${key}.mp4`);
  await run('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=1280x720:rate=25:duration=${VIDEO_SECONDS}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=44100:duration=${VIDEO_SECONDS}`,
    '-af',
    'volume=0.15',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    out,
  ]);
  return out;
}

/** Image unie avec le titre (sans le titre si drawtext n'est pas disponible). */
async function makeImage(
  dir: string,
  name: string,
  color: string,
  w: number,
  h: number,
  text: string,
): Promise<string> {
  const out = join(dir, `${name}.jpg`);
  const base = [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=${w}x${h}`,
    '-frames:v',
    '1',
  ];
  const label = text.replace(/[\\':%,]/g, ' ').replace(/^\[Test\]\s*/, '');
  const size = Math.round(w / 14);
  const drawtext =
    `drawtext=text='TEST':fontcolor=white@0.6:fontsize=${size}:x=(w-text_w)/2:y=h*0.12,` +
    `drawtext=text='${label}':fontcolor=white:fontsize=${Math.round(size * 0.55)}:x=(w-text_w)/2:y=(h-text_h)/2`;
  try {
    await run('ffmpeg', [...base, '-vf', drawtext, out]);
  } catch {
    await run('ffmpeg', [...base, out]);
  }
  return out;
}

// ── Envoi des fichiers ───────────────────────────────────

interface ApiMedia {
  id: string;
  status: 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';
  error?: string | null;
}

async function upload(
  t: Target,
  kind: 'VIDEO' | 'IMAGE',
  path: string,
): Promise<string> {
  const form = new FormData();
  form.append('kind', kind);
  form.append(
    'file',
    new Blob([await readFile(path)], {
      type: kind === 'VIDEO' ? 'video/mp4' : 'image/jpeg',
    }),
    basename(path),
  );
  const res = await fetch(`${API}/branches/${t.branchId}/media`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await jwt.signAsync({ sub: t.userId })}`,
    },
    body: form,
  });
  if (!res.ok)
    throw new Error(
      `envoi de ${basename(path)} → ${res.status} ${(await res.text()).slice(0, 500)}`,
    );
  const media = (await res.json()) as ApiMedia;
  if (kind === 'IMAGE') return media.id;
  const started = Date.now();
  while (Date.now() - started < PROCESSING_TIMEOUT_MS) {
    const m = await call<ApiMedia>(t.userId, 'GET', `/media/${media.id}`);
    if (m.status === 'READY') {
      process.stdout.write('\n');
      return media.id;
    }
    if (m.status === 'FAILED')
      throw new Error(
        `traitement de ${basename(path)} en échec : ${m.error ?? 'raison inconnue'}`,
      );
    process.stdout.write(
      `\r    traitement de ${basename(path)}… ${Math.round((Date.now() - started) / 1000)} s   `,
    );
    await sleep(3000);
  }
  throw new Error(`traitement de ${basename(path)} trop long`);
}

// ── Création ─────────────────────────────────────────────

interface ApiTeaching {
  id: string;
  title: string;
  status: string;
  awaitingFilmReview?: boolean;
}

async function findTeaching(
  t: Target,
  title: string,
): Promise<ApiTeaching | undefined> {
  const res = await call<{ items: ApiTeaching[] }>(
    t.userId,
    'GET',
    `/organizations/${t.orgId}/teachings?search=${encodeURIComponent(title)}&limit=100`,
  );
  return res.items.find((x) => x.title === title);
}

async function ensureTeaching(
  t: Target,
  dir: string,
  item: Item,
  genre: 'FILM' | 'DOCUMENTARY' | null,
  series?: { id: string; episodeNumber: number },
): Promise<ApiTeaching | null> {
  const found = await findTeaching(t, item.title);
  if (found) {
    if (found.status === 'DRAFT' && !DRY_RUN) {
      const p = await call<ApiTeaching>(
        t.userId,
        'POST',
        `/teachings/${found.id}/publish`,
        {},
      );
      log(`  ~ « ${item.title} » : brouillon existant publié (${p.status})`);
      return p;
    }
    log(`  = « ${item.title} » : déjà présent (${found.status}), ignoré`);
    return found;
  }
  if (DRY_RUN) {
    log(`  · « ${item.title} » : serait créé`);
    return null;
  }
  log(`  + « ${item.title} »`);
  const video = await makeVideo(dir, item.key);
  const cover = await makeImage(
    dir,
    `${item.key}-cover`,
    item.color,
    1280,
    720,
    item.title,
  );
  const poster = await makeImage(
    dir,
    `${item.key}-poster`,
    item.color,
    1000,
    1500,
    item.title,
  );
  const coverId = await upload(t, 'IMAGE', cover);
  const posterId = await upload(t, 'IMAGE', poster);
  const mediaId = await upload(t, 'VIDEO', video);
  const teaching = await call<ApiTeaching>(
    t.userId,
    'POST',
    `/branches/${t.branchId}/teachings`,
    {
      title: item.title,
      description: item.description,
      mediaId,
      coverId,
      posterId,
      ageRating: item.ageRating,
      access: 'FREE',
      rightsAttested: true,
      commentsEnabled: true,
      ...(genre ? { genre } : {}),
      ...(series
        ? { seriesId: series.id, episodeNumber: series.episodeNumber }
        : {}),
    },
  );
  const published = await call<ApiTeaching>(
    t.userId,
    'POST',
    `/teachings/${teaching.id}/publish`,
    {},
  );
  log(
    `    publié : ${teaching.id} (${published.status}${published.awaitingFilmReview ? ', en attente de validation' : ''})`,
  );
  return published;
}

async function ensureDrama(t: Target, dir: string): Promise<string | null> {
  const list = await call<{ id: string; title: string; type: string }[]>(
    t.userId,
    'GET',
    `/branches/${t.branchId}/series?type=DRAMA&search=${encodeURIComponent(DRAMA.title)}`,
  );
  const found = list.find((s) => s.title === DRAMA.title && s.type === 'DRAMA');
  if (found) {
    log(`= Drama « ${DRAMA.title} » : déjà présent (${found.id})`);
    return found.id;
  }
  if (DRY_RUN) {
    log(`· Drama « ${DRAMA.title} » : serait créé`);
    return null;
  }
  const cover = await makeImage(
    dir,
    'drama-cover',
    DRAMA.color,
    1280,
    720,
    DRAMA.title,
  );
  const poster = await makeImage(
    dir,
    'drama-poster',
    DRAMA.color,
    1000,
    1500,
    DRAMA.title,
  );
  const coverId = await upload(t, 'IMAGE', cover);
  const posterId = await upload(t, 'IMAGE', poster);
  const s = await call<{ id: string }>(
    t.userId,
    'POST',
    `/branches/${t.branchId}/series`,
    {
      title: DRAMA.title,
      description: DRAMA.description,
      type: 'DRAMA',
      coverId,
      posterId,
      ageRating: DRAMA.ageRating,
      access: 'FREE',
      language: 'fr',
    },
  );
  log(`+ Drama « ${DRAMA.title} » : ${s.id}`);
  return s.id;
}

// ── Programme ────────────────────────────────────────────

async function main() {
  setupJwt();
  const t = await findTarget();
  log(
    `Ministère « ${orgName} » · branche « ${t.branchName} » · publié au nom de ${t.userLabel}`,
  );
  log(`API : ${API}${DRY_RUN ? ' (essai à blanc : rien n’est créé)' : ''}\n`);
  if (!DRY_RUN)
    await run('ffmpeg', ['-version']).catch(() => {
      throw new Error('ffmpeg introuvable.');
    });

  const dir = await mkdtemp(join(tmpdir(), 'eclesify-films-'));
  try {
    log('Film');
    const film = await ensureTeaching(t, dir, FILM, 'FILM');
    log('Documentaire');
    await ensureTeaching(t, dir, DOCUMENTARY, 'DOCUMENTARY');
    log('Drama');
    const dramaId = await ensureDrama(t, dir);
    if (dramaId) {
      for (const [i, ep] of DRAMA.episodes.entries()) {
        await ensureTeaching(t, dir, ep, null, {
          id: dramaId,
          episodeNumber: i + 1,
        });
      }
    } else if (DRY_RUN) {
      for (const ep of DRAMA.episodes) log(`  · « ${ep.title} » : serait créé`);
    }

    // Premier film du ministère : validation Super Admin (libère tous les titres en attente)
    if (!DRY_RUN) {
      const waiting = await call<{ items: { id: string; title: string }[] }>(
        t.superAdminId ?? t.userId,
        'GET',
        `/admin/teachings?filmReview=true&organizationId=${t.orgId}&limit=50`,
      ).catch(() => ({ items: [] as { id: string; title: string }[] }));
      if (waiting.items.length === 0) {
        log(
          '\nAucun titre en attente de validation : tout est visible dans l’application.',
        );
      } else if (!APPROVE || !t.superAdminId) {
        log(
          `\n${waiting.items.length} titre(s) en attente : validez le premier film dans sa.eclesify.com (Prédications → « Premiers films à valider »).`,
        );
      } else {
        const first =
          waiting.items.find((w) => w.id === film?.id) ?? waiting.items[0];
        await call(
          t.superAdminId,
          'POST',
          `/admin/teachings/${first.id}/film-review/approve`,
          {},
        );
        log(
          `\nPremier film validé par le Super Admin : ${waiting.items.length} titre(s) désormais visibles.`,
        );
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  log('\nTerminé.');
}

main().catch((e: unknown) => {
  console.error(`\n✖ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});

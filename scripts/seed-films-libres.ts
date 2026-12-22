/**
 * Vrais films libres de droits pour un ministère, en production : un film, un drama de deux
 * épisodes et (à partir du 1er janvier 2027) un documentaire, tous du domaine public, avec des
 * affiches tirées de tableaux du domaine public. Les contenus « [Test] » (mire de test) du
 * ministère sont archivés.
 *
 * Œuvres (vérifiées sur Wikimedia Commons et Internet Archive) :
 *  - Film : « From the Manger to the Cross » (Kalem, 1912, Sidney Olcott), muet, cartons en anglais,
 *    domaine public. Affiche : Gerard van Honthorst, « L'Adoration des bergers » (1622).
 *  - Drama : « La Vie et la Passion de Jésus-Christ » (Pathé Frères, 1903), muet, cartons en
 *    anglais, domaine public ; coupé en deux épisodes juste avant le carton « The Raising of
 *    Lazarus ». Affiche : Carl Bloch, « Le Christ à Gethsémani » (1880).
 *  - Documentaire : « I Am the Way » (Religious Motion Picture Foundation, 1931), muet, tourné en
 *    Terre sainte ; domaine public aux États-Unis le 1er janvier 2027 : créé seulement à partir de
 *    cette date (relancer le script ce jour-là). Image : une vue du film.
 *
 * Usage (sur le serveur, depuis le dossier de l'API) :
 *   npx tsx scripts/seed-films-libres.ts "<nom exact du ministère>" [--keep-tests] [--api=URL] [--dry-run]
 *
 * Rejouable : un titre ou un drama déjà présent sous le même titre est ignoré.
 */
import 'dotenv/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';

// ── Œuvres ───────────────────────────────────────────────

type AgeRating = 'ALL' | 'AGE_12' | 'AGE_16';

const UA = 'eclesify-seed/1.0 (https://eclesify.com)';

const HONTHORST =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/0/05/Gerard_van_Honthorst_-_Adoration_of_the_Shepherds_%281622%29.jpg/1920px-Gerard_van_Honthorst_-_Adoration_of_the_Shepherds_%281622%29.jpg';
const BLOCH =
  'https://upload.wikimedia.org/wikipedia/commons/5/54/Carl_Heinrich_Bloch_-_Gethsemane.jpg';
const MANGER =
  'https://upload.wikimedia.org/wikipedia/commons/9/9a/From_the_Manger_to_the_Cross_%281912%29.webm';
const PASSION =
  'https://upload.wikimedia.org/wikipedia/commons/6/6c/La_vie_et_la_passion_de_Jesus_Christ_%281903%29.ogv';
const I_AM_THE_WAY =
  'https://archive.org/download/203506_I_Am_the_Way/203506_I_Am_the_Way_master.intros.mp4';

/** Coupure entre les deux épisodes du drama (début du carton « The Raising of Lazarus »). */
const PASSION_SPLIT_SEC = 1321.5;

/** Le documentaire de 1931 entre dans le domaine public aux États-Unis à cette date. */
const DOCUMENTARY_FROM = new Date('2027-01-01T00:00:00Z');

interface Work {
  key: string;
  title: string;
  description: string;
  ageRating: AgeRating;
  /** Vidéo source et extrait (secondes) */
  source: string;
  from?: number;
  to?: number;
  /** Hauteur de sortie (agrandit une source très petite) */
  height?: number;
  /** Image de pochette et d'affiche (sinon une vue du film) */
  image?: string;
}

const FILM: Work = {
  key: 'film',
  title: 'De la crèche à la croix',
  description:
    'La vie de Jésus, de sa naissance à Bethléem jusqu’à la croix, tournée en Égypte et en Palestine. ' +
    'Film muet de 1912 réalisé par Sidney Olcott pour la Kalem Company (titre original : « From the Manger to the Cross »), ' +
    'cartons en anglais.\n\n' +
    'Œuvre du domaine public (source : Wikimedia Commons). Affiche : Gerard van Honthorst, « L’Adoration des bergers » (1622), domaine public.',
  ageRating: 'ALL',
  source: MANGER,
  image: HONTHORST,
};

const DRAMA = {
  title: 'La Vie et la Passion de Jésus-Christ',
  description:
    'Les grands moments de la vie du Christ en tableaux colorés au pochoir, de la Nativité à la Passion. ' +
    'Film muet de Pathé Frères (1903, mise en scène Ferdinand Zecca et Lucien Nonguet), cartons en anglais.\n\n' +
    'Œuvre du domaine public (source : Wikimedia Commons). Affiche : Carl Bloch, « Le Christ à Gethsémani » (1880), domaine public.',
  ageRating: 'ALL' as AgeRating,
  image: BLOCH,
  episodes: [
    {
      key: 'passion-1',
      title: 'De la Nativité aux premiers miracles',
      description:
        'Épisode 1 : l’Annonciation, la Nativité, la fuite en Égypte, l’enfance de Jésus, ses premiers miracles et la pêche miraculeuse. ' +
        'Pathé Frères, 1903, domaine public.',
      ageRating: 'ALL',
      source: PASSION,
      to: PASSION_SPLIT_SEC,
      height: 360,
      image: BLOCH,
    },
    {
      key: 'passion-2',
      title: 'De Lazare à la Passion',
      description:
        'Épisode 2 : la résurrection de Lazare, la Transfiguration, l’entrée à Jérusalem, la Cène, Gethsémani, la Passion et la Résurrection. ' +
        'Pathé Frères, 1903, domaine public.',
      ageRating: 'ALL',
      source: PASSION,
      from: PASSION_SPLIT_SEC,
      height: 360,
      image: BLOCH,
    },
  ] satisfies Work[],
};

const DOCUMENTARY: Work = {
  key: 'documentaire',
  title: 'Je suis le chemin : sur les pas de Jésus en Terre sainte',
  description:
    'Les lieux de la vie et du ministère de Jésus filmés en Palestine en 1931 : marchés, champs, pêcheurs du lac de Tibériade, ' +
    'et scènes de l’Évangile jouées sur place. Film muet de la Religious Motion Picture Foundation (titre original : « I Am the Way »), ' +
    'cartons en anglais.\n\nŒuvre du domaine public (source : Internet Archive, collection Prelinger).',
  ageRating: 'ALL',
  source: I_AM_THE_WAY,
};

// ── Paramètres ───────────────────────────────────────────

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const option = (name: string) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const DRY_RUN = args.includes('--dry-run');
const KEEP_TESTS = args.includes('--keep-tests');
const [orgName] = positional;

if (!orgName) {
  console.error(
    'Usage : npx tsx scripts/seed-films-libres.ts "<nom exact du ministère>" [--keep-tests] [--api=URL] [--dry-run]',
  );
  process.exit(1);
}

const API =
  option('api') ?? `http://127.0.0.1:${process.env.PORT ?? '3000'}/api/v1`;
/** Un film de 70 min peut demander une longue conversion sur le serveur. */
const PROCESSING_TIMEOUT_MS = 4 * 60 * 60_000;

const log = (line: string) => console.log(line);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);

// ── Ministère, branche principale, administrateur ────────

interface Target {
  orgId: string;
  branchId: string;
  branchName: string;
  userId: string;
  userLabel: string;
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
    if (orgs.rows.length > 1)
      throw new Error(
        `${orgs.rows.length} ministères portent le nom « ${orgName} ». Arrêt, par prudence.`,
      );
    const org = orgs.rows[0];
    if (org.kind !== 'CHURCH')
      throw new Error(`« ${orgName} » n'est pas un ministère (${org.kind}).`);
    if (org.verification_status !== 'VERIFIED')
      throw new Error(
        `« ${orgName} » n'est pas vérifié (${org.verification_status}).`,
      );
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
    return {
      orgId: org.id,
      branchId: branch.id,
      branchName: branch.name,
      userId: user.id,
      userLabel:
        [user.first_name, user.last_name].filter(Boolean).join(' ') ||
        '(sans nom)',
    };
  } finally {
    await db.end();
  }
}

// ── Jeton d'accès et appels à l'API ──────────────────────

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
  t: Target,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await jwt.signAsync({ sub: t.userId })}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

// ── Fichiers ─────────────────────────────────────────────

/** Téléchargements partagés (la même source sert aux deux épisodes). */
const downloads = new Map<string, Promise<string>>();

function download(dir: string, url: string): Promise<string> {
  let p = downloads.get(url);
  if (!p) {
    p = (async () => {
      const out = join(
        dir,
        `src-${downloads.size}-${basename(new URL(url).pathname)}`,
      );
      log(
        `    téléchargement de ${decodeURIComponent(basename(new URL(url).pathname))}…`,
      );
      // curl : reprises automatiques, abandon si le débit tombe à presque rien pendant 2 min
      await run('curl', [
        '-fsSL',
        '--retry',
        '5',
        '--retry-delay',
        '10',
        '--retry-all-errors',
        '--speed-limit',
        '20000',
        '--speed-time',
        '120',
        '-A',
        UA,
        '-o',
        out,
        url,
      ]);
      log(`    ${((await stat(out)).size / 1e6).toFixed(1)} Mo reçus`);
      return out;
    })();
    downloads.set(url, p);
  }
  return p;
}

/** Vidéo MP4 (H.264, sans son : films muets) de l'extrait voulu. */
async function makeVideo(dir: string, w: Work): Promise<string> {
  const src = await download(dir, w.source);
  const out = join(dir, `${w.key}.mp4`);
  log('    conversion en MP4…');
  await run(
    'nice',
    [
      '-n',
      '19',
      'ffmpeg',
      '-y',
      '-loglevel',
      'error',
      ...(w.from ? ['-ss', String(w.from)] : []),
      '-i',
      src,
      ...(w.to ? ['-t', String(w.to - (w.from ?? 0))] : []),
      '-an',
      '-vf',
      w.height
        ? `scale=-2:${w.height}:flags=lanczos`
        : 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      out,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return out;
}

/** Image de pochette et d'affiche : le tableau, sinon une vue prise au quart du film. */
async function makeImage(dir: string, w: Work, video: string): Promise<string> {
  if (w.image) {
    const src = await download(dir, w.image);
    const out = join(dir, `${w.key}.jpg`);
    // Ré-encodage JPEG (format sûr pour l'API), au plus 2000 px de haut
    await run('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-i',
      src,
      '-vf',
      "scale=-2:'min(2000,ih)'",
      '-q:v',
      '3',
      out,
    ]);
    return out;
  }
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    video,
  ]);
  const out = join(dir, `${w.key}-vue.jpg`);
  await run('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-ss',
    String(Math.round(Number(stdout) / 4)),
    '-i',
    video,
    '-frames:v',
    '1',
    '-q:v',
    '3',
    out,
  ]);
  return out;
}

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
    const m = await call<ApiMedia>(t, 'GET', `/media/${media.id}`);
    if (m.status === 'READY') {
      process.stdout.write('\n');
      return media.id;
    }
    if (m.status === 'FAILED')
      throw new Error(
        `traitement de ${basename(path)} en échec : ${m.error ?? 'raison inconnue'}`,
      );
    process.stdout.write(
      `\r    traitement sur le serveur… ${Math.round((Date.now() - started) / 60_000)} min   `,
    );
    await sleep(10_000);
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

async function teachings(t: Target, search: string): Promise<ApiTeaching[]> {
  const res = await call<{ items: ApiTeaching[] }>(
    t,
    'GET',
    `/organizations/${t.orgId}/teachings?search=${encodeURIComponent(search)}&limit=100`,
  );
  return res.items;
}

async function ensureTeaching(
  t: Target,
  dir: string,
  w: Work,
  genre: 'FILM' | 'DOCUMENTARY' | null,
  series?: { id: string; episodeNumber: number },
) {
  const found = (await teachings(t, w.title)).find((x) => x.title === w.title);
  if (found) {
    if (found.status === 'DRAFT' && !DRY_RUN) {
      const p = await call<ApiTeaching>(
        t,
        'POST',
        `/teachings/${found.id}/publish`,
        {},
      );
      log(`  ~ « ${w.title} » : brouillon existant publié (${p.status})`);
    } else log(`  = « ${w.title} » : déjà présent (${found.status}), ignoré`);
    return;
  }
  if (DRY_RUN) {
    log(`  · « ${w.title} » : serait créé`);
    return;
  }
  log(`  + « ${w.title} »`);
  const video = await makeVideo(dir, w);
  const image = await makeImage(dir, w, video);
  const imageId = await upload(t, 'IMAGE', image);
  // Même image pour la pochette (recadrée en 16:9 et carré) et l'affiche (recadrée en 2:3)
  const posterId = await upload(t, 'IMAGE', image);
  const mediaId = await upload(t, 'VIDEO', video);
  const created = await call<ApiTeaching>(
    t,
    'POST',
    `/branches/${t.branchId}/teachings`,
    {
      title: w.title,
      description: w.description,
      mediaId,
      coverId: imageId,
      posterId,
      ageRating: w.ageRating,
      access: 'FREE',
      rightsAttested: true,
      commentsEnabled: true,
      // Cartons en anglais
      language: 'en',
      ...(genre ? { genre } : {}),
      ...(series
        ? { seriesId: series.id, episodeNumber: series.episodeNumber }
        : {}),
    },
  );
  const published = await call<ApiTeaching>(
    t,
    'POST',
    `/teachings/${created.id}/publish`,
    {},
  );
  log(
    `    publié : ${created.id} (${published.status}${published.awaitingFilmReview ? ', en attente de validation dans sa.eclesify.com' : ''})`,
  );
}

async function ensureDrama(t: Target, dir: string): Promise<string | null> {
  const list = await call<{ id: string; title: string; type: string }[]>(
    t,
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
  const image = await makeImage(
    dir,
    { ...DRAMA.episodes[0], key: 'drama' },
    '',
  );
  const coverId = await upload(t, 'IMAGE', image);
  const posterId = await upload(t, 'IMAGE', image);
  const s = await call<{ id: string }>(
    t,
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
      language: 'en',
    },
  );
  log(`+ Drama « ${DRAMA.title} » : ${s.id}`);
  return s.id;
}

/** Archive les contenus « [Test] » publiés (ils restent récupérables dans pro.eclesify.com). */
async function archiveTests(t: Target) {
  const tests = (await teachings(t, '[Test]')).filter(
    (x) => x.title.startsWith('[Test]') && x.status !== 'ARCHIVED',
  );
  if (tests.length === 0) {
    log('Aucun contenu « [Test] » à archiver.');
    return;
  }
  for (const x of tests) {
    if (DRY_RUN) log(`  · « ${x.title} » : serait archivé`);
    else {
      await call(t, 'POST', `/teachings/${x.id}/archive`);
      log(`  - « ${x.title} » : archivé`);
    }
  }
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

  const dir = await mkdtemp(join(tmpdir(), 'eclesify-films-libres-'));
  try {
    log('Film');
    await ensureTeaching(t, dir, FILM, 'FILM');
    log('Drama');
    const dramaId = await ensureDrama(t, dir);
    for (const [i, ep] of DRAMA.episodes.entries()) {
      if (dramaId)
        await ensureTeaching(t, dir, ep, null, {
          id: dramaId,
          episodeNumber: i + 1,
        });
      else log(`  · « ${ep.title} » : serait créé`);
    }
    log('Documentaire');
    if (Date.now() < DOCUMENTARY_FROM.getTime())
      log(
        `  « ${DOCUMENTARY.title} » : domaine public le 1er janvier 2027, relancez le script à partir de cette date.`,
      );
    else await ensureTeaching(t, dir, DOCUMENTARY, 'DOCUMENTARY');
    if (!KEEP_TESTS) {
      log('\nContenus de test');
      await archiveTests(t);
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

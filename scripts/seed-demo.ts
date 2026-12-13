/**
 * Données de démonstration : 5 églises fictives, chacune avec une prédication audio
 * et une prédication vidéo, créées en passant par l'API (comme un vrai pasteur).
 *
 * Contenus du domaine public :
 *  - audio : lectures LibriVox (Bible Louis Segond 1910, L'Imitation de Jésus-Christ) ;
 *  - images : film « From the Manger to the Cross » (1912).
 *
 * Usage : npx tsx scripts/seed-demo.ts <dossier des fichiers> [adresse de l'API]
 * Le dossier contient audio_1.mp3 … audio_5.mp3 et video_1.mp4 … video_5.mp4.
 * Rejouable : une église déjà présente est ignorée.
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const dir = process.argv[2];
const API = process.argv[3] ?? 'http://localhost:3000/api/v1';
if (!dir) {
  console.error('Usage : npx tsx scripts/seed-demo.ts <dossier> [api]');
  process.exit(1);
}

const CREDIT =
  'Lecture : LibriVox, domaine public. Images : « From the Manger to the Cross » (1912), domaine public.';

const churches = [
  {
    name: 'Église Évangélique Lumière du Plateau',
    city: 'Abidjan',
    mainBranch: 'Plateau',
    description:
      'Église fictive créée pour les tests. Une communauté qui vit de la Parole au cœur du Plateau.',
    pastor: { phone: '0701010101', firstName: 'Samuel', lastName: 'Kouadio' },
    series: { title: 'Évangile de Jean', type: 'SERIES' },
    audio: { title: 'Au commencement était la Parole', refs: ['Jean 1:1-14'] },
    video: {
      title: 'La lumière brille dans les ténèbres',
      refs: ['Jean 1:5', 'Jean 8:12'],
    },
  },
  {
    name: 'Assemblée Source de Vie',
    city: 'Yopougon',
    mainBranch: 'Yopougon',
    description:
      'Église fictive créée pour les tests. Prière, louange et enseignement chaque dimanche.',
    pastor: { phone: '0702020202', firstName: 'Grâce', lastName: 'Bamba' },
    series: { title: 'Paroles de consolation', type: 'PODCAST' },
    audio: {
      title: 'Que votre cœur ne se trouble point',
      refs: ['Jean 14:1-6'],
    },
    video: { title: 'Le cep et les sarments', refs: ['Jean 15:1-8'] },
  },
  {
    name: 'Ministère Parole Vivante',
    city: 'Bouaké',
    mainBranch: 'Bouaké Centre',
    description:
      'Église fictive créée pour les tests. Un ministère tourné vers les familles.',
    pastor: { phone: '0703030303', firstName: 'David', lastName: 'Koné' },
    series: null,
    audio: { title: 'Ruth, la fidélité récompensée', refs: ['Ruth 1:16-17'] },
    video: { title: 'Ton peuple sera mon peuple', refs: ['Ruth 1:16'] },
  },
  {
    name: 'Église Bonne Nouvelle de Cocody',
    city: 'Abidjan',
    mainBranch: 'Cocody',
    description:
      'Église fictive créée pour les tests. Méditation et vie intérieure.',
    pastor: { phone: '0704040404', firstName: 'Emmanuel', lastName: 'Yao' },
    series: { title: 'Grâce du matin', type: 'PODCAST' },
    audio: { title: 'Suivre le Christ, lumière du monde', refs: ['Jean 8:12'] },
    video: { title: 'Méditer la Parole chaque jour', refs: ['Psaumes 1:2'] },
  },
  {
    name: 'Tabernacle de la Grâce de San-Pedro',
    city: 'San-Pedro',
    mainBranch: 'San-Pedro',
    description:
      'Église fictive créée pour les tests. Une assemblée au bord de l’océan.',
    pastor: { phone: '0705050505', firstName: 'Joseph', lastName: 'Traoré' },
    series: { title: 'La Passion et la Résurrection', type: 'SERIES' },
    audio: { title: 'La Passion selon Jean', refs: ['Jean 18:1-14'] },
    video: { title: 'Il est ressuscité', refs: ['Jean 20:1-18'] },
  },
];

async function call<T>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

async function upload(
  token: string,
  branchId: string,
  kind: 'AUDIO' | 'VIDEO',
  path: string,
) {
  const form = new FormData();
  form.append('kind', kind);
  const type = kind === 'AUDIO' ? 'audio/mpeg' : 'video/mp4';
  form.append(
    'file',
    new Blob([await readFile(path)], { type }),
    basename(path),
  );
  const res = await fetch(`${API}/branches/${branchId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok)
    throw new Error(
      `envoi ${basename(path)} → ${res.status} ${await res.text()}`,
    );
  const media = (await res.json()) as { id: string };
  // Attente de la compression (audio et vidéo)
  for (let i = 0; i < 300; i++) {
    const m = await call<{ status: string; error?: string }>(
      'GET',
      `/media/${media.id}`,
      token,
    );
    if (m.status === 'READY') return media.id;
    if (m.status === 'FAILED')
      throw new Error(`traitement de ${basename(path)} : ${m.error}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`traitement de ${basename(path)} trop long`);
}

async function main() {
  const admin = await call<{ accessToken: string }>(
    'POST',
    '/auth/login',
    undefined,
    {
      email: process.env.SUPER_ADMIN_EMAIL,
      password: process.env.SUPER_ADMIN_PASSWORD,
    },
  );

  for (const [i, c] of churches.entries()) {
    const n = i + 1;
    const existing = await call<{ items: { name: string }[] }>(
      'GET',
      `/catalog/organizations?search=${encodeURIComponent(c.name)}`,
    );
    if (existing.items.some((o) => o.name === c.name)) {
      console.log(`= ${c.name} : déjà présente`);
      continue;
    }

    // Le pasteur se connecte avec son numéro (code universel de développement)
    const session = await call<{ accessToken: string }>(
      'POST',
      '/auth/otp/verify',
      undefined,
      {
        country: 'CI',
        phone: c.pastor.phone,
        code: process.env.OTP_DEFAULT_CODE ?? '2604',
      },
    );
    const token = session.accessToken;
    await call('PATCH', '/auth/me', token, {
      firstName: c.pastor.firstName,
      lastName: c.pastor.lastName,
    });

    const org = await call<{ id: string; mainBranchId: string }>(
      'POST',
      '/organizations',
      token,
      {
        country: 'CI',
        name: c.name,
        description: c.description,
        mainBranchName: c.mainBranch,
        city: c.city,
      },
    );
    await call(
      'PATCH',
      `/admin/organizations/${org.id}/verification`,
      admin.accessToken,
      { status: 'VERIFIED' },
    );

    const seriesId = c.series
      ? (
          await call<{ id: string }>(
            'POST',
            `/branches/${org.mainBranchId}/series`,
            token,
            {
              title: c.series.title,
              type: c.series.type,
              description: 'Série de démonstration.',
            },
          )
        ).id
      : undefined;

    for (const [kind, item, file, episode] of [
      ['AUDIO', c.audio, join(dir, `audio_${n}.mp3`), 1],
      ['VIDEO', c.video, join(dir, `video_${n}.mp4`), 2],
    ] as const) {
      const mediaId = await upload(token, org.mainBranchId, kind, file);
      const teaching = await call<{ id: string }>(
        'POST',
        `/branches/${org.mainBranchId}/teachings`,
        token,
        {
          title: item.title,
          description: CREDIT,
          bibleReferences: item.refs,
          mediaId,
          ...(seriesId ? { seriesId, episodeNumber: episode } : {}),
        },
      );
      await call('POST', `/teachings/${teaching.id}/publish`, token, {});
      console.log(
        `  ${kind === 'AUDIO' ? 'audio ' : 'vidéo '} publiée : ${item.title}`,
      );
    }
    console.log(
      `+ ${c.name} (pasteur ${c.pastor.firstName} ${c.pastor.lastName}, ${c.pastor.phone})`,
    );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

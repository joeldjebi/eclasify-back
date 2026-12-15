/**
 * Page web minimale d'un lien de partage (/s/:code) : aperçu Open Graph pour WhatsApp et
 * Facebook, ouverture de l'app par lien profond, et liens vers les stores en secours.
 */

export type SharePageData = {
  /** Ce qui est partagé : un message, une série ou un podcast */
  kind?: 'teaching' | 'series' | 'podcast';
  /** Nombre d'épisodes (série ou podcast) */
  episodeCount?: number;
  title: string;
  preacherName: string;
  churchName: string;
  imageUrl: string | null;
  pageUrl: string;
  deepLink: string;
  androidStoreUrl?: string;
  iosStoreUrl?: string;
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STYLE = `
  *{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
  background:#1c1714;color:#f6efe7;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
  main{max-width:420px;width:100%;text-align:center}
  img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:16px;background:#2b241f}
  h1{font-size:1.35rem;margin:20px 0 6px;line-height:1.3}p{margin:4px 0;color:#d8c9b8}
  .cta{display:block;margin:24px 0 12px;padding:14px 20px;border-radius:999px;background:#d99a3d;color:#1c1714;
  font-weight:700;text-decoration:none}.stores{font-size:.9rem}.stores a{color:#f0c27b;margin:0 8px}
  .brand{display:block;width:128px;height:auto;margin:0 auto 24px}`;

/** Logo Eclesify (lockup horizontal, version fond sombre — brand/logo), en ligne : aucune requête. */
const LOGO = `<svg class="brand" xmlns="http://www.w3.org/2000/svg" viewBox="0 19.25 467.44 110.25" role="img" aria-label="Eclesify"><title>Eclesify</title><g transform="translate(-4.98 -5.33) scale(1.25)"><path fill="#FBF7EE" stroke="#FBF7EE" stroke-width="4" stroke-linejoin="round" d="M20.00 62.50 C31.40 56.00 43.40 57.00 50 70 C56.60 57.00 68.60 56.00 80.00 62.50 L80.00 80.50 C68.60 74.00 56.60 75.00 50 88 C43.40 75.00 31.40 74.00 20.00 80.50 Z"/><g fill="none" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path stroke="#FBF7EE" d="M14.00 45.75 C27.68 38.60 42.08 39.70 50 54.00 C57.92 39.70 72.32 38.60 86.00 45.75"/><path stroke="#F2B544" d="M8.00 28.62 C23.96 20.50 40.76 21.75 50 38.00 C59.24 21.75 76.04 20.50 92.00 28.62"/></g></g><g transform="translate(148.94 0)"><path d="M34 34.5 H4.5 V95.5 H34 M4.5 65 H29 M84.23 61.28 A20.5 20.5 0 1 0 84.23 88.72 M108.0 30.5 V95.5 M127.0 75 H168.0 A20.5 20.5 0 1 0 163.20 88.18 M212.50 60.50 C209.00 56.50 204.50 54.50 199.00 54.50 C191.50 54.50 186.50 58.50 186.50 64.50 C186.50 71.00 192.50 73.00 199.50 75.00 C207.50 77.00 213.50 79.50 213.50 86.00 C213.50 92.00 208.00 95.50 199.50 95.50 C193.50 95.50 188.00 93.50 185.00 89.50 M227.0 54.5 V95.5 M255.0 95.5 V46 C255.0 35.5 256.5 30.5 266.5 30.5 M246.0 54.5 H265.5 M278.0 54.5 L300.1 93 M314.0 54.5 L290.0 121" fill="none" stroke="#FBF7EE" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="227.0" cy="36.5" r="5.58" fill="#FBF7EE"/></g></svg>`;

/** Page de partage. `nonce` autorise le seul script en ligne (redirection vers l'app). */
export function renderSharePage(data: SharePageData, nonce: string): string {
  const title = escapeHtml(data.title);
  const episodes =
    data.kind === 'teaching' || data.episodeCount === undefined
      ? ''
      : `${data.episodeCount} ${data.episodeCount > 1 ? 'épisodes' : 'épisode'}`;
  const subtitle = escapeHtml(
    [data.preacherName, data.churchName, episodes].filter(Boolean).join(' · '),
  );
  const image = data.imageUrl ? escapeHtml(data.imageUrl) : null;
  const deepLink = escapeHtml(data.deepLink);
  const stores = [
    data.androidStoreUrl
      ? `<a href="${escapeHtml(data.androidStoreUrl)}">Android</a>`
      : '',
    data.iosStoreUrl
      ? `<a href="${escapeHtml(data.iosStoreUrl)}">iPhone</a>`
      : '',
  ].filter(Boolean);
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} — Eclesify</title>
<meta name="description" content="${subtitle}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Eclesify">
<meta property="og:locale" content="fr_FR">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${subtitle}">
<meta property="og:url" content="${escapeHtml(data.pageUrl)}">
${image ? `<meta property="og:image" content="${image}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
<style>${STYLE}</style>
</head>
<body>
<main>
${LOGO}
${image ? `<img src="${image}" alt="">` : ''}
<h1>${title}</h1>
<p>${subtitle}</p>
<a class="cta" href="${deepLink}">${data.kind === 'teaching' || !data.kind ? "Écouter dans l'app Eclesify" : data.kind === 'podcast' ? "Ouvrir le podcast dans l'app Eclesify" : "Ouvrir la série dans l'app Eclesify"}</a>
<p class="stores">${
    stores.length
      ? `Pas encore l'app ? Téléchargez-la : ${stores.join('')}`
      : "L'application Eclesify arrive bientôt sur Android et iPhone."
  }</p>
</main>
<script nonce="${nonce}">window.location.href=${JSON.stringify(data.deepLink)};</script>
</body>
</html>`;
}

/** Page affichée quand le lien est inconnu ou l'enseignement retiré. */
export function renderShareNotFound(): string {
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Eclesify</title><style>${STYLE}</style></head>
<body><main>${LOGO}<h1>Ce contenu n'est plus disponible</h1>
<p>Le lien est peut-être incorrect, ou son contenu a été retiré par son église.</p></main></body></html>`;
}

/**
 * Page web minimale d'un lien de partage (/s/:code) : aperçu Open Graph pour WhatsApp et
 * Facebook, ouverture de l'app par lien profond, et liens vers les stores en secours.
 */

export type SharePageData = {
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
  font-weight:700;text-decoration:none}.stores{font-size:.9rem}.stores a{color:#f0c27b;margin:0 8px}`;

/** Page de partage. `nonce` autorise le seul script en ligne (redirection vers l'app). */
export function renderSharePage(data: SharePageData, nonce: string): string {
  const title = escapeHtml(data.title);
  const subtitle = escapeHtml(
    [data.preacherName, data.churchName].filter(Boolean).join(' · '),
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
${image ? `<img src="${image}" alt="">` : ''}
<h1>${title}</h1>
<p>${subtitle}</p>
<a class="cta" href="${deepLink}">Écouter dans l'app Eclesify</a>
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
<body><main><h1>Ce message n'est plus disponible</h1>
<p>Le lien est peut-être incorrect, ou l'enseignement a été retiré par son église.</p></main></body></html>`;
}

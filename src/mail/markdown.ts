/**
 * Markdown minimal → HTML sûr pour les e-mails d'information.
 *
 * Aucun HTML libre : tout le texte est échappé avant la mise en forme. Pris en charge :
 * titres (#, ##, ###), gras (**…**), italique (*…* ou _…_), liens [texte](https://…),
 * listes à puces (- …) et numérotées (1. …), citations (> …), séparateur (---), sauts de ligne.
 * Seuls les liens http(s) et mailto sont acceptés ; le reste reste du texte.
 */

export const BRAND_BLUE = '#2563EB';
export const BRAND_TEXT = '#0E1116';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const LINK = /\[([^\]\n]{1,300})\]\(((?:https?:\/\/|mailto:)[^\s)]{1,2000})\)/g;

function inline(raw: string): string {
  const links: string[] = [];
  // Liens extraits d'abord : leur adresse ne doit pas subir la mise en forme (_ et * dans l'URL)
  const withTokens = raw.replace(LINK, (_m, label: string, url: string) => {
    links.push(
      `<a href="${escapeHtml(url)}" style="color:${BRAND_BLUE};text-decoration:underline;">${escapeHtml(label)}</a>`,
    );
    return `\uE000${links.length - 1}\uE000`;
  });
  let html = escapeHtml(withTokens)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
  html = html.replace(
    /\uE000(\d+)\uE000/g,
    (_m, i: string) => links[Number(i)],
  );
  return html;
}

const P_STYLE = `margin:0 0 16px;font-size:16px;line-height:1.6;color:${BRAND_TEXT};`;
const H_STYLE = (size: number) =>
  `margin:24px 0 12px;font-size:${size}px;line-height:1.3;font-weight:700;color:${BRAND_TEXT};`;
const LIST_STYLE = `margin:0 0 16px;padding-left:22px;font-size:16px;line-height:1.6;color:${BRAND_TEXT};`;

export function markdownToHtml(markdown: string): string {
  const blocks = markdown
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n{2,}/);
  const out: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const first = lines[0];
    const heading = /^(#{1,3})\s+(.+)$/.exec(first);
    if (heading && lines.length === 1) {
      const size =
        heading[1].length === 1 ? 22 : heading[1].length === 2 ? 19 : 17;
      out.push(`<h2 style="${H_STYLE(size)}">${inline(heading[2])}</h2>`);
    } else if (/^(-{3,}|\*{3,})$/.test(block.trim())) {
      out.push(
        '<hr style="border:0;border-top:1px solid #E5E7EB;margin:24px 0;">',
      );
    } else if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      const items = lines.map(
        (l) =>
          `<li style="margin:0 0 6px;">${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`,
      );
      out.push(`<ul style="${LIST_STYLE}">${items.join('')}</ul>`);
    } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      const items = lines.map(
        (l) =>
          `<li style="margin:0 0 6px;">${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`,
      );
      out.push(`<ol style="${LIST_STYLE}">${items.join('')}</ol>`);
    } else if (lines.every((l) => /^>\s?/.test(l))) {
      const text = lines
        .map((l) => inline(l.replace(/^>\s?/, '')))
        .join('<br>');
      out.push(
        `<blockquote style="margin:0 0 16px;padding:4px 0 4px 16px;border-left:3px solid ${BRAND_BLUE};font-size:16px;line-height:1.6;color:#374151;">${text}</blockquote>`,
      );
    } else {
      // Un titre suivi de lignes : le titre est détaché
      let rest = lines;
      if (heading) {
        const size =
          heading[1].length === 1 ? 22 : heading[1].length === 2 ? 19 : 17;
        out.push(`<h2 style="${H_STYLE(size)}">${inline(heading[2])}</h2>`);
        rest = lines.slice(1);
      }
      out.push(`<p style="${P_STYLE}">${rest.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('\n');
}

/** Version texte brut du même Markdown (pour la partie text/plain de l'e-mail). */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(LINK, (_m, label: string, url: string) =>
      label === url ? url : `${label} (${url.replace(/^mailto:/, '')})`,
    )
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2')
    .replace(/^\s*[*•]\s+/gm, '- ')
    .replace(/^>\s?/gm, '');
}

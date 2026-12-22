import { XMLParser } from 'fast-xml-parser';
import { ImportError } from './remote-fetch';

/** Épisode d'un podcast, prêt à devenir un brouillon d'enseignement. */
export interface FeedEpisode {
  /** Identifiant stable (guid, sinon lien du fichier) : un épisode n'est jamais importé deux fois */
  externalId: string;
  title: string;
  description: string | null;
  /** AAAA-MM-JJ */
  preachedOn: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  coverUrl: string | null;
}

export interface ParsedFeed {
  title: string;
  description: string | null;
  imageUrl: string | null;
  episodes: FeedEpisode[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  isArray: (name) => name === 'item' || name === 'entry',
  // Pas de DTD ni d'entités externes : seules les entités XML standard sont décodées
  processEntities: true,
  htmlEntities: true,
});

type Node = Record<string, unknown>;

function text(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' || typeof v === 'number') {
    const s = String(v).trim();
    return s || null;
  }
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === 'object') return text((v as Node)['#text']);
  return null;
}

function attr(v: unknown, name: string): string | null {
  if (Array.isArray(v)) return attr(v[0], name);
  if (v && typeof v === 'object') return text((v as Node)[`@_${name}`]);
  return null;
}

/** Description HTML → texte brut, paragraphes conservés. */
export function plainText(html: string | null, max = 5000): string | null {
  if (!html) return null;
  const s = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
  return s ? s.slice(0, max) : null;
}

function isoDay(raw: string | null): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getUTCFullYear();
  if (year < 1950 || year > 2100) return null;
  return d.toISOString().slice(0, 10);
}

/** Flux RSS 2.0 (podcasts : Spotify, Apple, Anchor, SoundCloud…) ou Atom. */
export function parseFeed(xml: string): ParsedFeed {
  let doc: Node;
  try {
    doc = parser.parse(xml) as Node;
  } catch {
    throw new ImportError('Ce lien ne mène pas à un flux de podcast (RSS).');
  }
  const rss = doc.rss as Node | undefined;
  const channel = (rss?.channel ?? doc.feed) as Node | undefined;
  if (!channel || typeof channel !== 'object') {
    throw new ImportError(
      'Ce lien ne mène pas à un flux de podcast (RSS). Copiez le lien « RSS » donné par votre hébergeur de podcast.',
    );
  }
  const image =
    attr(channel['itunes:image'], 'href') ??
    text((channel.image as Node | undefined)?.url) ??
    text(channel.logo) ??
    null;
  const rawItems = (channel.item ?? channel.entry ?? []) as Node[];
  const episodes: FeedEpisode[] = [];
  for (const item of rawItems) {
    const enclosure = Array.isArray(item.enclosure)
      ? (item.enclosure as Node[])[0]
      : (item.enclosure as Node | undefined);
    const atomLink = (
      Array.isArray(item.link) ? (item.link as unknown[]) : [item.link]
    ).find((l) => attr(l, 'rel') === 'enclosure');
    const mediaUrl =
      attr(enclosure, 'url') ??
      attr(atomLink, 'href') ??
      attr(item['media:content'], 'url');
    const mediaType =
      attr(enclosure, 'type') ??
      attr(atomLink, 'type') ??
      attr(item['media:content'], 'type');
    const externalId =
      text(item.guid) ?? text(item.id) ?? mediaUrl ?? text(item.title);
    if (!externalId) continue;
    episodes.push({
      externalId: externalId.slice(0, 1000),
      title: (plainText(text(item.title), 200) ?? 'Sans titre').slice(0, 200),
      description: plainText(
        text(item['content:encoded']) ??
          text(item.description) ??
          text(item['itunes:summary']) ??
          text(item.summary),
      ),
      preachedOn: isoDay(
        text(item.pubDate) ?? text(item.published) ?? text(item.updated),
      ),
      mediaUrl,
      mediaType,
      coverUrl: attr(item['itunes:image'], 'href'),
    });
  }
  return {
    title: (plainText(text(channel.title), 300) ?? 'Podcast').slice(0, 300),
    description: plainText(
      text(channel.description) ??
        text(channel['itunes:summary']) ??
        text(channel.subtitle),
    ),
    imageUrl: image,
    episodes,
  };
}

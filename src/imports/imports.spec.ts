import { parseFeed, plainText } from './feed';
import {
  ImportError,
  assertPublicUrl,
  detectMime,
  directDownloadUrl,
  isBlockedIp,
  kindOfMime,
} from './remote-fetch';
import { verificationCode } from './imports.service';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Église Source &amp; Vie</title>
    <description><![CDATA[<p>Nos messages du dimanche.</p><p>ECLESIFY-ABC234</p>]]></description>
    <itunes:image href="https://cdn.example.org/podcast.jpg"/>
    <item>
      <title>La foi qui déplace les montagnes</title>
      <guid isPermaLink="false">ep-2</guid>
      <pubDate>Sun, 14 Dec 2026 09:00:00 GMT</pubDate>
      <content:encoded><![CDATA[<p>Matthieu 17.<br/>Bonne écoute</p>]]></content:encoded>
      <enclosure url="https://cdn.example.org/ep2.mp3" type="audio/mpeg" length="123"/>
      <itunes:image href="https://cdn.example.org/ep2.jpg"/>
    </item>
    <item>
      <title>Annonce</title>
      <guid>ep-1</guid>
      <pubDate>pas une date</pubDate>
    </item>
  </channel>
</rss>`;

describe('flux de podcast', () => {
  it('lit le podcast et ses épisodes', () => {
    const feed = parseFeed(RSS);
    expect(feed.title).toBe('Église Source & Vie');
    expect(feed.imageUrl).toBe('https://cdn.example.org/podcast.jpg');
    expect(feed.description).toContain('ECLESIFY-ABC234');
    expect(feed.episodes).toHaveLength(2);
    expect(feed.episodes[0]).toEqual({
      externalId: 'ep-2',
      title: 'La foi qui déplace les montagnes',
      description: 'Matthieu 17.\nBonne écoute',
      preachedOn: '2026-12-14',
      mediaUrl: 'https://cdn.example.org/ep2.mp3',
      mediaType: 'audio/mpeg',
      coverUrl: 'https://cdn.example.org/ep2.jpg',
    });
    // Sans fichier ni date valide
    expect(feed.episodes[1]).toMatchObject({
      externalId: 'ep-1',
      mediaUrl: null,
      preachedOn: null,
    });
  });

  it('refuse une page qui n’est pas un flux', () => {
    expect(() => parseFeed('<html><body>Bonjour</body></html>')).toThrow(
      ImportError,
    );
  });

  it('n’interprète pas les entités externes (XXE)', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>
      <rss><channel><title>&x;</title></channel></rss>`;
    let title = '';
    try {
      title = parseFeed(xml).title;
    } catch {
      title = '';
    }
    expect(title).not.toContain('root:');
  });

  it('texte brut depuis du HTML', () => {
    expect(plainText('<p>Un</p><p>Deux &amp; trois</p>')).toBe(
      'Un\nDeux & trois',
    );
    expect(plainText('')).toBeNull();
  });
});

describe('liens et adresses', () => {
  it.each([
    ['127.0.0.1', true],
    ['10.2.3.4', true],
    ['172.20.0.1', true],
    ['192.168.1.10', true],
    ['169.254.169.254', true],
    ['100.64.0.1', true],
    ['0.0.0.0', true],
    ['::1', true],
    ['fd00::1', true],
    ['::ffff:127.0.0.1', true],
    ['8.8.8.8', false],
    ['185.215.167.87', false],
    ['2a00:1450:4007::200e', false],
  ])('adresse %s interdite : %s', (ip, blocked) => {
    expect(isBlockedIp(ip)).toBe(blocked);
  });

  it('refuse les liens non http, avec identifiants ou vers le réseau interne', async () => {
    await expect(assertPublicUrl('ftp://x.org/a.mp3', false)).rejects.toThrow(
      ImportError,
    );
    await expect(
      assertPublicUrl('https://user:pass@x.org/a.mp3', false),
    ).rejects.toThrow(ImportError);
    await expect(
      assertPublicUrl('http://127.0.0.1:8080/a.mp3', false),
    ).rejects.toThrow('Ce lien n’est pas accepté.');
    await expect(assertPublicUrl('http://[::1]/a.mp3', false)).rejects.toThrow(
      'Ce lien n’est pas accepté.',
    );
    // Autorisé seulement pour les tests
    await expect(
      assertPublicUrl('http://127.0.0.1:8080/a.mp3', true),
    ).resolves.toBeInstanceOf(URL);
  });

  it('liens de partage Google Drive et Dropbox → téléchargement direct', () => {
    expect(
      directDownloadUrl(
        'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing',
      ),
    ).toBe(
      'https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOp&export=download&confirm=t',
    );
    expect(
      directDownloadUrl('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp'),
    ).toContain('id=1AbCdEfGhIjKlMnOp');
    expect(
      directDownloadUrl('https://www.dropbox.com/s/abc/culte.mp3?dl=0'),
    ).toBe('https://www.dropbox.com/s/abc/culte.mp3?dl=1');
    expect(directDownloadUrl('https://cdn.example.org/a.mp3')).toBe(
      'https://cdn.example.org/a.mp3',
    );
  });

  it('type du fichier : en-tête précis, sinon extension, sinon type annoncé', () => {
    expect(detectMime('audio/mpeg; charset=x', 'a.bin')).toBe('audio/mpeg');
    expect(detectMime('application/octet-stream', 'culte.m4a')).toBe(
      'audio/mp4',
    );
    expect(detectMime(null, 'video', 'video/mp4')).toBe('video/mp4');
    expect(detectMime('audio/x-mpeg', 'a')).toBe('audio/mpeg');
    expect(kindOfMime('audio/mpeg')).toBe('AUDIO');
    expect(kindOfMime('video/mp4')).toBe('VIDEO');
    expect(kindOfMime('text/html')).toBeNull();
  });

  it('code de vérification lisible, sans caractères ambigus', () => {
    const code = verificationCode();
    expect(code).toMatch(/^ECLESIFY-[A-HJ-NP-Z2-9]{6}$/);
    expect(verificationCode()).not.toBe(code);
  });
});

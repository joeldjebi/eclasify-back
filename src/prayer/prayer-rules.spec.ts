import { randomBytes } from 'node:crypto';
import { decryptText, encryptText, parsePrayerKey } from './prayer-crypto';
import {
  cleanPrayerText,
  detectDistress,
  presentHelpLines,
  prayerDisplayName,
  retentionCutoff,
  wallDisplayName,
} from './prayer-rules';

describe('chiffrement des prières', () => {
  const key = randomBytes(32);

  it('chiffre et déchiffre, sans texte en clair', () => {
    const stored = encryptText(key, 'Priez pour ma mère', 'prayer:abc');
    expect(stored).not.toContain('Priez');
    expect(stored.startsWith('v1.')).toBe(true);
    expect(decryptText(key, stored, 'prayer:abc')).toBe('Priez pour ma mère');
  });

  it('refuse un autre contexte, une autre clé ou un texte altéré', () => {
    const stored = encryptText(key, 'secret', 'prayer:abc');
    expect(() => decryptText(key, stored, 'prayer:autre')).toThrow();
    expect(() => decryptText(randomBytes(32), stored, 'prayer:abc')).toThrow();
    const parts = stored.split('.');
    parts[3] = Buffer.from('altéré').toString('base64');
    expect(() => decryptText(key, parts.join('.'), 'prayer:abc')).toThrow();
  });

  it('produit un résultat différent à chaque chiffrement', () => {
    expect(encryptText(key, 'a', 'c')).not.toBe(encryptText(key, 'a', 'c'));
  });

  it('lit une clé base64 ou hexadécimale de 32 octets, refuse le reste', () => {
    expect(parsePrayerKey(key.toString('base64'))).toEqual(key);
    expect(parsePrayerKey(key.toString('hex'))).toEqual(key);
    expect(() => parsePrayerKey('court')).toThrow();
  });
});

describe('détection de détresse', () => {
  it.each([
    'Je veux mourir',
    'j’ai envie de mourir',
    'Je pense au suicide',
    'Parfois je voudrais me faire du mal',
    'I want to end my life',
    "I don't want to live anymore",
    'thinking about self-harm',
    'JE VEUX METTRE FIN À MES JOURS',
  ])('reconnaît « %s »', (text) => {
    expect(detectDistress(text)).toBe(true);
  });

  it.each([
    'Priez pour la guérison de ma mère',
    'Je veux réussir mon examen',
    'Mon voisin est mort hier, priez pour sa famille',
    'Please pray for my job interview',
  ])('ne se déclenche pas pour « %s »', (text) => {
    expect(detectDistress(text)).toBe(false);
  });
});

describe('règles diverses', () => {
  it('nettoie le texte', () => {
    expect(cleanPrayerText('  Bonjour   \r\n\r\n\r\n\r\nSeigneur  ')).toBe(
      'Bonjour\n\nSeigneur',
    );
  });

  it('affiche « Un fidèle » / « Anonyme » selon la langue', () => {
    expect(prayerDisplayName('Paul', true)).toBe('Un fidèle');
    expect(prayerDisplayName('Paul', false)).toBe('Paul');
    expect(prayerDisplayName(null, false, 'en')).toBe('A believer');
    expect(wallDisplayName('Paul', true)).toBe('Anonyme');
    expect(wallDisplayName('Paul', true, 'en')).toBe('Anonymous');
  });

  it('présente les numéros d’aide sans en inventer', () => {
    expect(presentHelpLines(null, 'fr')).toEqual([]);
    expect(presentHelpLines('n’importe quoi', 'fr')).toEqual([]);
    expect(
      presentHelpLines(
        [{ label: 'Écoute', labelEn: 'Listening', phone: '1' }],
        'en',
      ),
    ).toEqual([{ label: 'Listening', phone: '1' }]);
  });

  it('calcule la limite de conservation à 6 mois', () => {
    const cutoff = retentionCutoff(new Date('2026-12-15T10:00:00Z'));
    expect(cutoff.toISOString().slice(0, 10)).toBe('2026-06-15');
  });
});

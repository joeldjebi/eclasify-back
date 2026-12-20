import { VerificationStatus } from '../generated/prisma/client';
import {
  channelStatusFor,
  durationExceededMessage,
  INVALID_LINK_MESSAGE,
  looksLikeSameName,
  nameWords,
  normalizeLinks,
  servantDurationLimits,
  servantSlugBase,
  statusAfterEdit,
} from './servant-rules';

describe('Règles des serviteurs', () => {
  describe('normalizeLinks', () => {
    it('garde les réseaux connus en https et retire les vides', () => {
      expect(
        normalizeLinks({
          facebook: ' https://www.facebook.com/prophete.jean ',
          youtube: 'https://youtu.be/abc',
          tiktok: '',
          website: 'https://jean-ministere.org/',
          autre: 'https://exemple.com',
        }),
      ).toEqual({
        facebook: 'https://www.facebook.com/prophete.jean',
        youtube: 'https://youtu.be/abc',
        website: 'https://jean-ministere.org/',
      });
    });

    it('renvoie null quand rien n’est renseigné', () => {
      expect(normalizeLinks(undefined)).toBeNull();
      expect(normalizeLinks({ facebook: '  ' })).toBeNull();
    });

    it.each([
      [{ facebook: 'http://facebook.com/x' }],
      [{ youtube: 'https://exemple.com/video' }],
      [{ instagram: 'pas un lien' }],
      [{ website: 42 }],
      [['https://facebook.com']],
    ])('refuse %j', (raw) => {
      expect(() => normalizeLinks(raw)).toThrow(INVALID_LINK_MESSAGE);
    });

    it('accepte les sous-domaines du réseau (m.facebook.com)', () => {
      expect(normalizeLinks({ facebook: 'https://m.facebook.com/x' })).toEqual({
        facebook: 'https://m.facebook.com/x',
      });
    });
  });

  it('construit l’adresse publique à partir du type et du nom', () => {
    expect(servantSlugBase('Prophète', 'Jean K.')).toBe('prophete-jean-k');
    expect(servantSlugBase('', '¡¡')).toBe('serviteur');
    expect(servantSlugBase('Prophète', 'Prophète Jean K.')).toBe(
      'prophete-jean-k',
    );
    expect(servantSlugBase('Pasteur', 'Pasteurs unis')).toBe(
      'pasteur-pasteurs-unis',
    );
  });

  describe('statusAfterEdit', () => {
    it('un changement de nom ou de type repasse en validation', () => {
      expect(statusAfterEdit(VerificationStatus.VERIFIED, true)).toBe(
        VerificationStatus.PENDING,
      );
    });
    it('la biographie seule ne change rien', () => {
      expect(statusAfterEdit(VerificationStatus.VERIFIED, false)).toBe(
        VerificationStatus.VERIFIED,
      );
    });
    it('un profil refusé corrigé repasse en attente', () => {
      expect(statusAfterEdit(VerificationStatus.REJECTED, false)).toBe(
        VerificationStatus.PENDING,
      );
    });
    it('un profil suspendu ne se modifie pas', () => {
      expect(statusAfterEdit(VerificationStatus.SUSPENDED, false)).toBeNull();
    });
  });

  describe('homonymes', () => {
    it('ignore les titres et les mots courts', () => {
      expect(nameWords('Pasteur David Koné', 'de')).toEqual(['david', 'kone']);
    });
    it('deux mots en commun suffisent', () => {
      expect(
        looksLikeSameName(
          nameWords('Prophète David Koné'),
          nameWords('David', 'Koné'),
        ),
      ).toBe(true);
    });
    it('un seul prénom commun ne suffit pas', () => {
      expect(
        looksLikeSameName(nameWords('David Koné'), nameWords('David Yao')),
      ).toBe(false);
    });
    it('un nom d’un seul mot compare ce mot', () => {
      expect(
        looksLikeSameName(nameWords('Elisée'), nameWords('Elisée', 'Kouadio')),
      ).toBe(true);
    });
  });

  describe('chaîne du serviteur', () => {
    it('recopie le statut du profil : validé → VERIFIED, le reste → SUSPENDED', () => {
      expect(channelStatusFor(VerificationStatus.VERIFIED)).toBe('VERIFIED');
      for (const s of ['PENDING', 'REJECTED', 'SUSPENDED'] as const) {
        expect(channelStatusFor(VerificationStatus[s])).toBe('SUSPENDED');
      }
    });

    it('calcule les limites de durée en secondes à partir des minutes du pays', () => {
      expect(
        servantDurationLimits({
          servantAudioMaxMinutes: 90,
          servantVideoMaxMinutes: 30,
        }),
      ).toEqual({ audioMaxSec: 5400, videoMaxSec: 1800 });
    });

    it('formule le refus d’une durée trop longue', () => {
      expect(durationExceededMessage('VIDEO', 1800)).toBe(
        'Votre vidéo dépasse 30 minutes.',
      );
      expect(durationExceededMessage('AUDIO', 5400)).toBe(
        'Votre audio dépasse 90 minutes.',
      );
      expect(durationExceededMessage('AUDIO', 60)).toBe(
        'Votre audio dépasse 1 minute.',
      );
    });
  });
});

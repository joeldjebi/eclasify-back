import { autoModerationFlags, canAutoPublish } from './auto-moderation';

describe('Publication automatique : filtres', () => {
  it('un témoignage ordinaire passe', () => {
    expect(
      autoModerationFlags(
        'Après six mois sans travail, j’ai signé mon contrat lundi. Gloire à Dieu, Psaume 23 v.1 !',
      ),
    ).toEqual([]);
    expect(
      autoModerationFlags('Ma mère est sortie de l’hôpital le 12/03/2026.'),
    ).toEqual([]);
  });

  it('liens, pseudos, sites', () => {
    expect(autoModerationFlags('Voir https://exemple.org')).toContain('link');
    expect(autoModerationFlags('allez sur www.gagner.biz')).toContain('link');
    expect(autoModerationFlags('mon site gagnant.com')).toContain('link');
    expect(autoModerationFlags('suivez @prophete_du_jour')).toContain('link');
  });

  it('e-mails', () => {
    expect(autoModerationFlags('Écrivez à frere.paul@gmail.com')).toContain(
      'email',
    );
  });

  it('numéros de téléphone, avec ou sans séparateurs', () => {
    expect(autoModerationFlags('Appelez le 07 07 12 34 56')).toContain('phone');
    expect(autoModerationFlags('+225 0707123456')).toContain('phone');
    expect(autoModerationFlags('0707-12-34-56')).toContain('phone');
    // Une année ou un verset ne sont pas des numéros
    expect(autoModerationFlags('En 2026, Jean 3.16')).not.toContain('phone');
  });

  it('mots blessants, sans accents ni casse, en mot entier', () => {
    expect(autoModerationFlags('Ce pasteur est un ESCROC')).toContain('word');
    expect(autoModerationFlags('un vrai crétin')).toContain('word');
    expect(autoModerationFlags('Contactez-moi sur WhatsApp')).toContain('word');
    // « pd » seulement en mot entier : « pdf » passe
    expect(autoModerationFlags('le pdf de la prédication')).toEqual([]);
  });

  it('canAutoPublish : réglage du pays et tous les textes', () => {
    expect(canAutoPublish(true, 'Merci Seigneur', null)).toBe(true);
    expect(canAutoPublish(undefined, 'Merci Seigneur')).toBe(true);
    expect(canAutoPublish(false, 'Merci Seigneur')).toBe(false);
    expect(canAutoPublish(true, 'Merci', 'appelez le 0707123456')).toBe(false);
  });
});

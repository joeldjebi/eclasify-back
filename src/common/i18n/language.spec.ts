import {
  languageFromAcceptLanguage,
  resolveLanguage,
  translated,
} from './language';

describe('languageFromAcceptLanguage', () => {
  it('retient en si la première langue prise en charge est l’anglais', () => {
    expect(languageFromAcceptLanguage('en-US,en;q=0.9,fr;q=0.8')).toBe('en');
    expect(languageFromAcceptLanguage('de-DE, en;q=0.8, fr;q=0.5')).toBe('en');
    expect(languageFromAcceptLanguage('fr;q=0.4, en;q=0.9')).toBe('en');
  });

  it('retient fr sinon', () => {
    expect(languageFromAcceptLanguage('fr-FR,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(languageFromAcceptLanguage('es-ES')).toBe('fr');
    expect(languageFromAcceptLanguage('en;q=0, fr')).toBe('fr');
  });

  it('renvoie null sans en-tête', () => {
    expect(languageFromAcceptLanguage(undefined)).toBeNull();
    expect(languageFromAcceptLanguage('  ')).toBeNull();
  });
});

describe('resolveLanguage', () => {
  it('?lang passe avant tout', () => {
    expect(
      resolveLanguage({ query: 'en', acceptLanguage: 'fr', userLocale: 'fr' }),
    ).toBe('en');
    expect(resolveLanguage({ query: 'FR', acceptLanguage: 'en' })).toBe('fr');
  });

  it('ignore un ?lang inconnu', () => {
    expect(resolveLanguage({ query: 'de', acceptLanguage: 'en' })).toBe('en');
  });

  it('puis Accept-Language, puis la langue du compte, puis fr', () => {
    expect(resolveLanguage({ acceptLanguage: 'en', userLocale: 'fr' })).toBe(
      'en',
    );
    expect(resolveLanguage({ userLocale: 'en' })).toBe('en');
    expect(resolveLanguage({ userLocale: null })).toBe('fr');
    expect(resolveLanguage({})).toBe('fr');
  });
});

describe('translated', () => {
  it('replie sur le français si la traduction est vide', () => {
    expect(translated('en', 'Deuil', 'Grief')).toBe('Grief');
    expect(translated('en', 'Deuil', '  ')).toBe('Deuil');
    expect(translated('en', 'Deuil', null)).toBe('Deuil');
    expect(translated('fr', 'Deuil', 'Grief')).toBe('Deuil');
  });
});

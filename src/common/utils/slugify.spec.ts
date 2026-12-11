import { slugify } from './slugify';

describe('slugify', () => {
  it('retire les accents et la ponctuation', () => {
    expect(slugify("Église de la Grâce d'Abidjan")).toBe(
      'eglise-de-la-grace-d-abidjan',
    );
  });

  it('nettoie les tirets en trop', () => {
    expect(slugify('  --Ministère   X!!  ')).toBe('ministere-x');
  });
});

import { commentAuthorName, countLinks } from './comment-rules';

describe('Règles des commentaires', () => {
  it('compte les liens', () => {
    expect(countLinks('Amen !')).toBe(0);
    expect(countLinks('voir https://a.ci et http://b.ci')).toBe(2);
    expect(countLinks('www.a.ci https://b.ci www.c.ci')).toBe(3);
  });

  it('affiche le nom de l’auteur', () => {
    expect(
      commentAuthorName({ firstName: 'Jean', lastName: 'Kouassi' }, false),
    ).toBe('Jean K.');
    expect(
      commentAuthorName({ firstName: 'Jean', lastName: 'Kouassi' }, true),
    ).toBe('Jean Kouassi');
    expect(commentAuthorName({ firstName: null, lastName: null }, false)).toBe(
      'Fidèle',
    );
    expect(commentAuthorName({ firstName: 'Awa', lastName: null }, false)).toBe(
      'Awa',
    );
  });
});

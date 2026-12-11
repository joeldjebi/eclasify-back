import { hashPassword, verifyPassword } from './password';

describe('password', () => {
  it('vérifie le bon mot de passe et refuse un mauvais', async () => {
    const stored = await hashPassword('un-mot-de-passe-solide');
    expect(stored.startsWith('scrypt$')).toBe(true);
    await expect(
      verifyPassword('un-mot-de-passe-solide', stored),
    ).resolves.toBe(true);
    await expect(verifyPassword('autre-mot-de-passe', stored)).resolves.toBe(
      false,
    );
  });

  it('produit un hash différent à chaque fois (sel aléatoire)', async () => {
    const a = await hashPassword('identique-123');
    const b = await hashPassword('identique-123');
    expect(a).not.toBe(b);
  });

  it('refuse un format inconnu', async () => {
    await expect(verifyPassword('x', 'md5$abc')).resolves.toBe(false);
  });
});

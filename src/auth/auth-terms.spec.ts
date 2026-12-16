import { AuthService, TERMS_VERSION } from './auth.service';

function build(existing: { termsAcceptedAt: Date | null } | null) {
  const user = {
    id: 'u1',
    status: 'ACTIVE',
    termsAcceptedAt: existing?.termsAcceptedAt ?? null,
  };
  const prisma = {
    user: {
      upsert: jest.fn((args: { create: Record<string, unknown> }) =>
        Promise.resolve(
          existing
            ? user
            : { ...user, termsAcceptedAt: args.create.termsAcceptedAt ?? null },
        ),
      ),
      update: jest.fn(() =>
        Promise.resolve({ ...user, termsAcceptedAt: new Date() }),
      ),
    },
  };
  const service = new AuthService(
    prisma as never,
    { verify: jest.fn().mockResolvedValue(true) } as never,
    { issue: jest.fn().mockResolvedValue({ accessToken: 'a' }) } as never,
    {
      resolvePhone: jest.fn().mockResolvedValue({
        country: { id: 'c1' },
        phone: '+2250700000000',
      }),
    } as never,
    {} as never,
    { cancel: jest.fn().mockResolvedValue(false) } as never,
    {} as never,
  );
  return { service, prisma };
}

const dto = { country: 'CI', phone: '0700000000', code: '1234' };

describe('acceptTerms à la connexion par code', () => {
  it('création du compte : enregistre l’acceptation et la version', async () => {
    const { service, prisma } = build(null);
    await service.verifyOtp({ ...dto, acceptTerms: true });
    const create = prisma.user.upsert.mock.calls[0][0].create;
    expect(create.termsAcceptedAt).toBeInstanceOf(Date);
    expect(create.termsVersion).toBe(TERMS_VERSION);
  });

  it('champ absent : aucun enregistrement, la connexion reste possible', async () => {
    const { service, prisma } = build(null);
    await expect(service.verifyOtp(dto)).resolves.toBeDefined();
    const create = prisma.user.upsert.mock.calls[0][0].create;
    expect(create.termsAcceptedAt).toBeUndefined();
  });

  it('compte existant sans acceptation : enregistrée si la case est cochée', async () => {
    const { service, prisma } = build({ termsAcceptedAt: null });
    await service.verifyOtp({ ...dto, acceptTerms: true });
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('compte ayant déjà accepté : date conservée', async () => {
    const { service, prisma } = build({
      termsAcceptedAt: new Date('2026-01-01'),
    });
    await service.verifyOtp({ ...dto, acceptTerms: true });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

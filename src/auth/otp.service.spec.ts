import { OtpService } from './otp.service';

/** Base et services simulés : aucun SMS ni base réels. */
function setup(env: Record<string, unknown>) {
  const codes: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: jest.fn(),
    otpCode: {
      findMany: jest.fn(() => Promise.resolve([])),
      updateMany: jest.fn(),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const row = { id: String(codes.length + 1), attempts: 0, ...data };
        codes.push(row);
        return Promise.resolve(row);
      }),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
    otpCode: {
      findFirst: jest.fn(() => Promise.resolve(codes.at(-1) ?? null)),
      update: jest.fn(),
    },
  };
  const values: Record<string, unknown> = {
    OTP_SECRET: 'x'.repeat(32),
    OTP_TTL_MINUTES: 5,
    OTP_MAX_ATTEMPTS: 5,
    OTP_LENGTH: 4,
    OTP_RESEND_COOLDOWN_SEC: 60,
    OTP_MAX_PER_HOUR: 5,
    ...env,
  };
  const config = { get: (k: string) => values[k] };
  const sms = { queue: jest.fn() };
  const service = new OtpService(
    prisma as never,
    sms as never,
    config as never,
  );
  return { service, sms };
}

describe('OtpService : comptes de revue des stores', () => {
  const REVIEW = '+2250100000001';
  const env = {
    REVIEW_PHONES: `${REVIEW},+2250100000002`,
    REVIEW_OTP_CODE: '1357',
  };

  it('numéro de revue : aucun SMS, le code fixe est accepté', async () => {
    const { service, sms } = setup(env);
    await service.send(REVIEW);
    expect(sms.queue).not.toHaveBeenCalled();
    expect(await service.verify(REVIEW, '1357')).toBe(true);
  });

  it('numéro de revue : un autre code est refusé', async () => {
    const { service } = setup(env);
    await service.send(REVIEW);
    expect(await service.verify(REVIEW, '0000')).toBe(false);
  });

  it('numéro ordinaire : SMS envoyé, le code de revue ne marche pas', async () => {
    const { service, sms } = setup(env);
    const phone = '+2250700000009';
    await service.send(phone);
    expect(sms.queue).toHaveBeenCalledTimes(1);
    const calls = sms.queue.mock.calls as unknown[][];
    const message = String(calls[0][1]);
    const sent = /code est (\d{4})/.exec(message)?.[1];
    if (sent !== '1357') {
      expect(await service.verify(phone, '1357')).toBe(false);
    }
  });

  it('numéro de revue avec le code universel de développement actif', async () => {
    const { service } = setup({ ...env, OTP_DEFAULT_CODE: '2604' });
    await service.send(REVIEW);
    expect(await service.verify(REVIEW, '1357')).toBe(true);
  });
});

import { RequestTimeoutException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { CampaignWorker } from '../mail/campaign-worker';
import { MailService, MailTimeoutError } from '../mail/mail.service';
import { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { CommunicationsService } from './communications.service';

describe('CommunicationsService.sendTest', () => {
  const prisma = {
    user: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ email: 'sa@exemple.com', locale: 'fr' }),
    },
  } as unknown as PrismaService;
  const build = (mail: Partial<MailService>, audit: Partial<AuditService>) =>
    new CommunicationsService(
      prisma,
      audit as AuditService,
      { driver: 'smtp', ...mail } as MailService,
      {} as CampaignWorker,
      { get: () => 2000 } as unknown as ConfigService<Env, true>,
    );

  it('répond même si l’écriture d’audit ne se termine jamais', async () => {
    jest.useFakeTimers();
    const service = build(
      { sendNow: jest.fn().mockResolvedValue(undefined) },
      { log: () => new Promise<void>(() => undefined) },
    );
    const result = service.sendTest('u1', { subject: 'S', body: 'B' });
    await jest.advanceTimersByTimeAsync(3_500);
    await expect(result).resolves.toEqual({ sentTo: 'sa@exemple.com' });
    jest.useRealTimers();
  });

  it('renvoie une erreur claire (408) si le serveur e-mail ne répond pas à temps', async () => {
    const service = build(
      { sendNow: jest.fn().mockRejectedValue(new MailTimeoutError(20_000)) },
      { log: jest.fn() },
    );
    await expect(
      service.sendTest('u1', { subject: 'S', body: 'B' }),
    ).rejects.toBeInstanceOf(RequestTimeoutException);
  });
});

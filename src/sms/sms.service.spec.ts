import { Logger } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { SmsService } from './sms.service';
import { SmsSendError, SmsSender } from './sms.types';

describe('SmsService', () => {
  let audit: { log: jest.Mock };
  beforeEach(() => {
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const make = (send: jest.Mock) =>
    new SmsService(
      { name: 'fake', send: send as SmsSender['send'] },
      audit as unknown as AuditService,
      [1, 1],
    );

  it('réessaie 2 fois puis réussit', async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(new SmsSendError('503'))
      .mockRejectedValueOnce(new Error('réseau'))
      .mockResolvedValueOnce(undefined);
    expect(await make(send).deliver('+2250700000000', 'x')).toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('après 3 échecs : journalise et trace dans l’audit sans le code ni le numéro complet', async () => {
    const send = jest
      .fn()
      .mockRejectedValue(
        new SmsSendError('refus du message 123456', true, 503),
      );
    expect(
      await make(send).deliver('+2250700000044', 'code 123456', 'login'),
    ).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
    const entry = (audit.log.mock.calls as unknown[][])[0][0] as {
      action: string;
      data: Record<string, unknown>;
    };
    expect(entry.action).toBe('sms.failed');
    expect(entry.data.purpose).toBe('login');
    expect(entry.data.attempts).toBe(3);
    expect(entry.data.status).toBe(503);
    expect(JSON.stringify(entry)).not.toContain('123456');
    expect(JSON.stringify(entry)).not.toContain('+2250700000044');
  });

  it('erreur non réessayable : un seul essai', async () => {
    const send = jest
      .fn()
      .mockRejectedValue(new SmsSendError('400', false, 400));
    expect(await make(send).deliver('+2250700000000', 'x')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('queue rend la main tout de suite ; flush attend la fin', async () => {
    let resolve!: () => void;
    const send = jest.fn(() => new Promise<void>((r) => (resolve = r)));
    const service = make(send);
    service.queue('+2250700000000', 'x');
    expect(send).toHaveBeenCalledTimes(1);
    const flushed = service.flush();
    resolve();
    await flushed;
  });
});

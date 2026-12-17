import { BadRequestException } from '@nestjs/common';
import { resolvePeriod } from './admin-finance-report.service';
import { safePayload } from './admin-transactions.service';

describe('resolvePeriod', () => {
  const now = new Date('2026-12-17T10:00:00Z');

  it('prend le mois en cours (UTC) par défaut', () => {
    const { start, end } = resolvePeriod({}, now);
    expect(start.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('inclut le jour de fin', () => {
    const { start, end } = resolvePeriod(
      { from: '2026-11-01', to: '2026-11-30' },
      now,
    );
    expect(start.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('refuse une période inversée ou trop longue', () => {
    expect(() =>
      resolvePeriod({ from: '2026-12-10', to: '2026-12-01' }, now),
    ).toThrow(BadRequestException);
    expect(() =>
      resolvePeriod({ from: '2000-01-01', to: '2026-12-01' }, now),
    ).toThrow(BadRequestException);
  });
});

describe('safePayload', () => {
  it('ne garde que la liste blanche, jamais de données de carte', () => {
    expect(
      safePayload({
        status: 'success',
        amount: 100,
        fees: 3,
        cardNumber: '4111111111111111',
        cvv: '123',
        nested: { pan: '4111' },
      }),
    ).toEqual({ status: 'success', amount: 100, fees: 3 });
  });

  it('renvoie null pour une valeur qui n’est pas un objet', () => {
    expect(safePayload(null)).toBeNull();
    expect(safePayload('x')).toBeNull();
    expect(safePayload([1])).toBeNull();
  });
});

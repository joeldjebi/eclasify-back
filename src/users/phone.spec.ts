import { toE164 } from './phone';

const ci = { phoneCode: '+225', phoneLength: 10 };

describe('toE164', () => {
  it.each([
    ['0700000000', '+2250700000000'],
    ['07 00 00 00 00', '+2250700000000'],
    ['07.00.00.00.00', '+2250700000000'],
    ['+225 07 00 00 00 00', '+2250700000000'],
    ['2250700000000', '+2250700000000'],
  ])('normalise %s', (input, expected) => {
    expect(toE164(input, ci)).toBe(expected);
  });

  it.each([
    ['070000000'], // trop court
    ['07000000000'], // trop long
    ['+33 6 00 00 00 00'], // autre indicatif
  ])('refuse %s', (input) => {
    expect(toE164(input, ci)).toBeNull();
  });
});

describe('toE164 (France : 9 chiffres, préfixe national « 0 »)', () => {
  const fr = { phoneCode: '+33', phoneLength: 9 };

  it.each([
    ['06 12 34 56 78', '+33612345678'],
    ['0612345678', '+33612345678'],
    ['612345678', '+33612345678'],
    ['+33 6 12 34 56 78', '+33612345678'],
    ['+33 06 12 34 56 78', '+33612345678'],
    ['33612345678', '+33612345678'],
  ])('normalise %s', (input, expected) => {
    expect(toE164(input, fr)).toBe(expected);
  });

  it.each([['06 12 34 56'], ['16 12 34 56 78 9'], ['+225 07 00 00 00 00']])(
    'refuse %s',
    (input) => {
      expect(toE164(input, fr)).toBeNull();
    },
  );
});

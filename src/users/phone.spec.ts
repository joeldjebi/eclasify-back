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

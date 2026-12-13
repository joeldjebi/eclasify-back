import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, Matches } from 'class-validator';

/** Sigle : 1 à 12 caractères, lettres majuscules, chiffres, points et tirets. */
export const ACRONYM_PATTERN = /^[A-Z0-9][A-Z0-9.-]{0,11}$/;

/**
 * Champ « sigle » (ex : MPV) : mis en majuscules et débarrassé des espaces ;
 * une chaîne vide ou `null` retire le sigle.
 */
export function AcronymField() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const v = value.replace(/\s+/g, '').toUpperCase();
      return v === '' ? null : v;
    }),
    IsOptional(),
    Matches(ACRONYM_PATTERN, {
      message:
        'Sigle invalide : 12 caractères maximum, lettres, chiffres, points ou tirets.',
    }),
  );
}

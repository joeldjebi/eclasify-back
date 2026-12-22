import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentProvider as Code } from '../../generated/prisma/client';
import { FineoPayClient } from '../fineopay.client';
import { CURRENCY_UNAVAILABLE, resolveCheckout } from './checkout';
import { FineoPayLinkProvider } from './fineopay-link.provider';
import { parseCurrencies } from './payment-provider';
import { PaymentProviderRegistry } from './payment-provider.registry';

const config = (values: Record<string, unknown>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

const registry = (currencies?: string) =>
  new PaymentProviderRegistry(
    new FineoPayLinkProvider(
      { isConfigured: () => true } as unknown as FineoPayClient,
      config({ FINEOPAY_CURRENCIES: currencies }) as never,
    ),
  );

describe('devise encaissable par l’agrégateur', () => {
  it('lit FINEOPAY_CURRENCIES (XOF par défaut)', () => {
    expect(parseCurrencies(undefined)).toEqual(['XOF']);
    expect(parseCurrencies('')).toEqual(['XOF']);
    expect(parseCurrencies(' xof, eur ,bad1')).toEqual(['XOF', 'EUR']);
    expect(parseCurrencies('*')).toEqual(['*']);
  });

  it('accepte un pays en XOF', async () => {
    const choice = await resolveCheckout(
      registry(),
      { paymentProvider: Code.FINEOPAY_LINK, iso2: 'CI', currencyCode: 'XOF' },
      undefined,
    );
    expect(choice.provider.code).toBe(Code.FINEOPAY_LINK);
  });

  it('refuse un pays en euros (jamais débité en XOF)', async () => {
    const error = await resolveCheckout(
      registry(),
      { paymentProvider: Code.FINEOPAY_LINK, iso2: 'FR', currencyCode: 'EUR' },
      undefined,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).message).toBe(CURRENCY_UNAVAILABLE);
  });

  it('accepte l’euro une fois déclaré encaissable', async () => {
    await expect(
      resolveCheckout(
        registry('XOF,EUR'),
        {
          paymentProvider: Code.FINEOPAY_LINK,
          iso2: 'FR',
          currencyCode: 'EUR',
        },
        undefined,
      ),
    ).resolves.toBeDefined();
  });
});

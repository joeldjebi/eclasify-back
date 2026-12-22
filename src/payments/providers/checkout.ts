import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { PaymentProvider as ProviderCode } from '../../generated/prisma/client';
import {
  ChannelType,
  PaymentProvider,
  ProviderUserError,
} from './payment-provider';
import { PaymentProviderRegistry } from './payment-provider.registry';

export const UNAVAILABLE =
  'Le paiement n’est pas disponible pour le moment. Réessayez dans un instant.';
export const CURRENCY_UNAVAILABLE =
  'Le paiement en ligne n’est pas encore disponible dans ce pays.';
export const CHANNEL_REQUIRED = 'Choisissez un moyen de paiement.';
export const CHANNEL_UNAVAILABLE =
  'Ce moyen de paiement n’est pas disponible pour le moment. Choisissez-en un autre.';

export interface CheckoutChoice {
  provider: PaymentProvider;
  /** Canal choisi (PSP) ; null avec FineoPay Lien */
  channel: string | null;
  channelType: ChannelType | null;
}

/**
 * Agrégateur du pays et canal choisi, validés AVANT de créer le paiement : configuration complète
 * (sinon 503 lisible), canal obligatoire et actif si l'agrégateur en exige un (sinon ignoré).
 */
export async function resolveCheckout(
  registry: PaymentProviderRegistry,
  country: {
    paymentProvider?: ProviderCode | null;
    iso2?: string;
    currencyCode?: string;
  },
  channel: string | undefined,
): Promise<CheckoutChoice> {
  const provider = registry.forCountry(country);
  // Devise non encaissable par l'agrégateur (ex. EUR chez FineoPay, compte en XOF) : refus net,
  // jamais un débit du même montant dans une autre devise
  if (
    country.currencyCode &&
    provider.supportsCurrency &&
    !provider.supportsCurrency(country.currencyCode)
  ) {
    throw new HttpException(
      CURRENCY_UNAVAILABLE,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (!provider.isConfigured()) {
    throw new HttpException(UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE);
  }
  if (!provider.requiresChannel) {
    return { provider, channel: null, channelType: null };
  }
  if (!channel) throw new BadRequestException(CHANNEL_REQUIRED);
  const found = (await provider.listChannels(country.iso2)).find(
    (c) => c.code === channel,
  );
  if (!found) throw new BadRequestException(CHANNEL_UNAVAILABLE);
  return { provider, channel: found.code, channelType: found.type };
}

/** Erreur à renvoyer au fidèle quand la création du paiement échoue chez l'agrégateur. */
export function checkoutFailure(error: unknown): HttpException {
  if (error instanceof ProviderUserError) {
    return new HttpException(error.userMessage, error.httpStatus);
  }
  return new HttpException(
    'Le paiement n’a pas pu être préparé. Réessayez dans un instant.',
    HttpStatus.BAD_GATEWAY,
  );
}

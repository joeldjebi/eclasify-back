import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';
import { PaymentProvider as ProviderCodeEnum } from '../../generated/prisma/client';
import { isValidCallbackToken, presentedToken } from '../callback-token';
import { parseNotification, ParsedNotification } from '../fineopay.adapter';
import { FineoPayClient } from '../fineopay.client';
import {
  CreatePaymentInput,
  CreatePaymentResult,
  NotificationRequest,
  PaymentChannel,
  PaymentProvider,
  parseCurrencies,
  ProviderBalance,
} from './payment-provider';

/**
 * FineoPay « Lien » : l'intégration d'origine, réemballée sans changer son comportement (mêmes
 * appels, même adresse de notification, même preuve par adresse de retour).
 */
@Injectable()
export class FineoPayLinkProvider implements PaymentProvider {
  readonly code = ProviderCodeEnum.FINEOPAY_LINK;
  readonly requiresChannel = false;

  constructor(
    private readonly client: FineoPayClient,
    private readonly config?: ConfigService<Env, true>,
  ) {}

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  /** FineoPay encaisse dans la devise du compte marchand (FINEOPAY_CURRENCIES, XOF par défaut). */
  supportsCurrency(currencyCode: string): boolean {
    const accepted = parseCurrencies(
      this.config?.get('FINEOPAY_CURRENCIES', { infer: true }),
    );
    return (
      accepted.includes('*') || accepted.includes(currencyCode.toUpperCase())
    );
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const checkout = await this.client.createCheckout({
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      description: input.description,
      returnUrl: input.returnUrl,
      callbackUrl: input.callbackUrl,
      payer: input.payer,
    });
    return {
      checkoutUrl: checkout.paymentUrl,
      providerReference: checkout.providerReference,
    };
  }

  fetchStatus(providerReference: string): Promise<ParsedNotification> {
    return this.client.fetchStatus(providerReference);
  }

  parseNotification(body: unknown): ParsedNotification {
    return parseNotification(body);
  }

  /** Comme la route actuelle : sans jeton la notification n'est qu'un signal (revérifié) ; un jeton présenté doit être le bon. */
  authenticateNotification(req: NotificationRequest): boolean {
    const presented = presentedToken(req.headers, req.query);
    if (!presented) return true;
    return isValidCallbackToken(
      this.config?.get('FINEOPAY_CALLBACK_TOKEN', { infer: true }),
      presented,
    );
  }

  getBalances(): Promise<ProviderBalance[] | null> {
    return Promise.resolve(null);
  }

  listChannels(): Promise<PaymentChannel[]> {
    return Promise.resolve([]);
  }
}

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';
import { PaymentProvider as ProviderCodeEnum } from '../../generated/prisma/client';
import { ParsedNotification } from '../fineopay.adapter';
import {
  DEFAULT_CHANNELS,
  parsePspNotification,
  verifyPspSignature,
} from './fineopay-psp.adapter';
import { FineoPayPspClient } from './fineopay-psp.client';
import {
  CreatePaymentInput,
  CreatePaymentResult,
  NotificationRequest,
  PaymentChannel,
  PaymentProvider,
  parseCurrencies,
  ProviderBalance,
} from './payment-provider';

const CHANNELS_TTL_MS = 5 * 60_000;

/** FineoPay PSP : canal choisi avant le paiement, webhooks signés, solde en lecture seule. */
@Injectable()
export class FineoPayPspProvider implements PaymentProvider {
  readonly code = ProviderCodeEnum.FINEOPAY_PSP;
  readonly requiresChannel = true;
  private cache?: { at: number; channels: PaymentChannel[] };

  constructor(
    private readonly client: FineoPayPspClient,
    private readonly config: ConfigService<Env, true>,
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

  /** Vrai si le secret de signature des webhooks est renseigné. */
  isWebhookConfigured(): boolean {
    return this.client.hasWebhookSecret();
  }

  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    return this.client.initiate(input);
  }

  fetchStatus(providerReference: string): Promise<ParsedNotification> {
    return this.client.fetchStatus(providerReference);
  }

  parseNotification(body: unknown): ParsedNotification {
    return parsePspNotification(body);
  }

  authenticateNotification(req: NotificationRequest): boolean {
    const h = (k: string) => {
      const v = req.headers[k];
      return Array.isArray(v) ? v[0] : v;
    };
    return verifyPspSignature(
      req.body,
      this.config.get('FINEOPAY_PSP_WEBHOOK_SECRET', { infer: true }),
      h('x-signature') ?? h('x-fineopay-signature') ?? h('x-webhook-signature'),
      req.rawBody,
    );
  }

  async getBalances(): Promise<ProviderBalance[] | null> {
    return this.client.balances();
  }

  /** Canaux actifs (Mobile Money, carte), en cache quelques minutes ; liste par défaut si l'appel échoue. */
  async listChannels(): Promise<PaymentChannel[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < CHANNELS_TTL_MS) {
      return this.cache.channels;
    }
    try {
      const channels = await this.client.channels();
      this.cache = { at: now, channels };
      return channels;
    } catch {
      return this.cache?.channels ?? DEFAULT_CHANNELS;
    }
  }

  /** Vide le cache (tests, lecture « en direct » de la console). */
  clearChannelCache() {
    this.cache = undefined;
  }
}

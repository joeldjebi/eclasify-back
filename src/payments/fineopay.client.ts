import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import {
  authHeaders,
  buildCheckoutBody,
  CheckoutInput,
  CheckoutResult,
  ParsedNotification,
  parseCheckoutResponse,
  parseNotification,
} from './fineopay.adapter';

export class FineoPayError extends Error {}

/** Client HTTP de FineoPay : délai maximal, aucune clé dans les messages ni les journaux. */
@Injectable()
export class FineoPayClient {
  private readonly logger = new Logger('FineoPay');

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  /** Vrai si l'adresse, le code business, la clé et le jeton de callback sont renseignés. */
  isConfigured(): boolean {
    return !!(
      this.get('FINEOPAY_BASE_URL') &&
      this.get('FINEOPAY_BUSINESS_CODE') &&
      this.get('FINEOPAY_API_KEY') &&
      this.get('FINEOPAY_CALLBACK_TOKEN')
    );
  }

  get hasStatusRoute(): boolean {
    return this.isConfigured() && !!this.get('FINEOPAY_STATUS_PATH');
  }

  private url(path: string): string {
    return `${this.get('FINEOPAY_BASE_URL')!.replace(/\/+$/, '')}${path}`;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    // Garde-fou : les tests ne parlent jamais au vrai FineoPay
    if (
      this.get('NODE_ENV') === NodeEnv.Test &&
      !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(this.url(path))
    ) {
      throw new FineoPayError('Appel externe interdit pendant les tests');
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.get('FINEOPAY_TIMEOUT_MS'),
    );
    try {
      const res = await fetch(this.url(path), {
        method,
        headers: {
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...authHeaders(
            this.get('FINEOPAY_API_KEY')!,
            this.get('FINEOPAY_BUSINESS_CODE')!,
          ),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        this.logger.warn(
          `${method} ${path} → HTTP ${res.status} ${text.replace(/\s+/g, ' ').slice(0, 200)}`,
        );
        throw new FineoPayError(`HTTP ${res.status}`);
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new FineoPayError('Réponse non JSON');
      }
    } catch (e) {
      if (e instanceof FineoPayError) throw e;
      const timeout = e instanceof Error && e.name === 'AbortError';
      this.logger.warn(
        `${method} ${path} : ${timeout ? 'délai dépassé' : 'erreur réseau'}`,
      );
      throw new FineoPayError(timeout ? 'Délai dépassé' : 'Erreur réseau');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Crée le lien de paiement ; lève FineoPayError si FineoPay refuse ou ne répond pas. */
  async createCheckout(
    input: Omit<CheckoutInput, 'businessCode'>,
  ): Promise<CheckoutResult> {
    const body = buildCheckoutBody({
      ...input,
      businessCode: this.get('FINEOPAY_BUSINESS_CODE')!,
    });
    const res = await this.call(
      'POST',
      this.get('FINEOPAY_CHECKOUT_PATH'),
      body,
    );
    const parsed = parseCheckoutResponse(res);
    if (!parsed) {
      this.logger.warn('Réponse de création sans URL de paiement https');
      throw new FineoPayError('Réponse inattendue');
    }
    return parsed;
  }

  /** Revérifie une transaction (si FINEOPAY_STATUS_PATH est défini : « {reference} » y est remplacé). */
  async fetchStatus(reference: string): Promise<ParsedNotification> {
    const template = this.get('FINEOPAY_STATUS_PATH');
    if (!template) throw new FineoPayError('Route de vérification absente');
    const path = template.replace('{reference}', encodeURIComponent(reference));
    return parseNotification(await this.call('GET', path));
  }
}

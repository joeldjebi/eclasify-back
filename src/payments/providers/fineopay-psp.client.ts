import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../../config/env.validation';
import {
  buildInitiateBody,
  parseBalances,
  parseChannels,
  parseInitiateResponse,
  parsePspNotification,
  PspNotification,
  pspErrorCode,
  PSP_ERRORS,
} from './fineopay-psp.adapter';
import {
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentChannel,
  ProviderBalance,
  ProviderUserError,
} from './payment-provider';

export class FineoPayPspError extends Error {}

/**
 * Routes PSP autorisées. Aucun transfert sortant (/transfers, /payout…) : les retraits des
 * ministères restent MANUELS. Tout autre chemin est refusé par le client lui-même.
 */
const ALLOWED: { method: 'GET' | 'POST'; path: RegExp }[] = [
  { method: 'POST', path: /^\/payments\/initiate$/ },
  { method: 'GET', path: /^\/payments\/[^/]+\/status$/ },
  { method: 'GET', path: /^\/balances$/ },
  { method: 'GET', path: /^\/channels$/ },
  { method: 'POST', path: /^\/webhooks$/ },
];

/** Client HTTP de FineoPay PSP : délai maximal, aucune clé dans les messages ni les journaux. */
@Injectable()
export class FineoPayPspClient {
  private readonly logger = new Logger('FineoPayPSP');

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  /** Vrai si l'adresse et la clé sont renseignées. */
  isConfigured(): boolean {
    return !!(
      this.get('FINEOPAY_PSP_BASE_URL') && this.get('FINEOPAY_PSP_API_KEY')
    );
  }

  hasWebhookSecret(): boolean {
    return !!this.get('FINEOPAY_PSP_WEBHOOK_SECRET');
  }

  environment(): 'sandbox' | 'live' {
    return this.get('FINEOPAY_PSP_ENVIRONMENT') ?? 'sandbox';
  }

  private url(path: string): string {
    return `${this.get('FINEOPAY_PSP_BASE_URL')!.replace(/\/+$/, '')}${path}`;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    opts: { auth?: boolean } = {},
  ): Promise<unknown> {
    if (!ALLOWED.some((a) => a.method === method && a.path.test(path))) {
      throw new FineoPayPspError('Route PSP non autorisée');
    }
    if (!this.get('FINEOPAY_PSP_BASE_URL')) {
      throw new FineoPayPspError('FineoPay PSP non configuré');
    }
    // Garde-fou : les tests ne parlent jamais au vrai FineoPay
    if (
      this.get('NODE_ENV') === NodeEnv.Test &&
      !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(this.url(path))
    ) {
      throw new FineoPayPspError('Appel externe interdit pendant les tests');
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
          'content-type': 'application/json',
          'x-environment': this.environment(),
          ...(opts.auth === false
            ? {}
            : { 'x-api-key': this.get('FINEOPAY_PSP_API_KEY') ?? '' }),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const raw = await res.text();
      let json: unknown;
      try {
        json = raw ? (JSON.parse(raw) as unknown) : {};
      } catch {
        json = undefined;
      }
      if (!res.ok) {
        const code = pspErrorCode(json);
        this.logger.warn(
          `${method} ${path} → HTTP ${res.status} ${code ?? ''}`.trim(),
        );
        const known = code ? PSP_ERRORS[code] : undefined;
        if (known)
          throw new ProviderUserError(known.message, known.status, code);
        throw new FineoPayPspError(`HTTP ${res.status}`);
      }
      if (json === undefined) throw new FineoPayPspError('Réponse non JSON');
      return json;
    } catch (e) {
      if (e instanceof FineoPayPspError || e instanceof ProviderUserError) {
        throw e;
      }
      const timeout = e instanceof Error && e.name === 'AbortError';
      this.logger.warn(
        `${method} ${path} : ${timeout ? 'délai dépassé' : 'erreur réseau'}`,
      );
      throw new FineoPayPspError(timeout ? 'Délai dépassé' : 'Erreur réseau');
    } finally {
      clearTimeout(timer);
    }
  }

  async initiate(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const res = await this.call(
      'POST',
      '/payments/initiate',
      buildInitiateBody(input),
    );
    const parsed = parseInitiateResponse(res);
    if (!parsed) {
      this.logger.warn('Réponse de création sans transactionId');
      throw new FineoPayPspError('Réponse inattendue');
    }
    return parsed;
  }

  async fetchStatus(transactionId: string): Promise<PspNotification> {
    return parsePspNotification(
      await this.call(
        'GET',
        `/payments/${encodeURIComponent(transactionId)}/status`,
      ),
    );
  }

  /** Solde du compte : LECTURE SEULE. */
  async balances(): Promise<ProviderBalance[]> {
    return parseBalances(await this.call('GET', '/balances'));
  }

  /** Canaux (route publique : sans clé). */
  async channels(): Promise<PaymentChannel[]> {
    return parseChannels(
      await this.call('GET', '/channels', undefined, { auth: false }),
    );
  }

  /** Enregistre l'adresse de notification chez FineoPay (action manuelle du Super Admin). */
  async registerWebhook(webhookUrl: string): Promise<unknown> {
    const res = await this.call('POST', '/webhooks', {
      name: 'Eclesify',
      webhookUrl,
      eventTypes: [
        'payment.initiated',
        'payment.completed',
        'payment.failed',
        'payment.cancelled',
      ],
      transactionTypes: ['payment'],
      isActive: true,
      maxRetries: 5,
      timeoutSeconds: 30,
    });
    const data = (res as { data?: Record<string, unknown> }).data ?? {};
    return { id: data.id ?? null, webhookUrl: data.webhookUrl ?? webhookUrl };
  }
}

import {
  FetchFn,
  isRetryableStatus,
  networkError,
  readErrorBody,
  SmsSendError,
  SmsSender,
} from '../sms.types';

export interface OrangeSmsOptions {
  clientId: string;
  clientSecret: string;
  /** Adresse expéditeur du contrat, ex : tel:+2250000 */
  sender: string;
  /** Nom d'expéditeur validé par Orange (facultatif, 11 caractères max.) */
  senderName?: string;
  timeoutMs: number;
  fetch?: FetchFn;
  now?: () => number;
}

const TOKEN_URL = 'https://api.orange.com/oauth/v3/token';
const SMS_URL = 'https://api.orange.com/smsmessaging/v1/outbound';
/** Marge avant l'expiration du jeton : on le renouvelle un peu avant */
const TOKEN_MARGIN_MS = 60_000;

/**
 * Orange SMS API (Côte d'Ivoire et autres pays Orange Afrique).
 * Documentation : https://developer.orange.com/apis/sms/getting-started
 *
 * 1. Jeton OAuth2 « client credentials » :
 *    POST https://api.orange.com/oauth/v3/token
 *    Authorization: Basic base64(client_id:client_secret)
 *    Content-Type: application/x-www-form-urlencoded, corps : grant_type=client_credentials
 *    → { token_type: "Bearer", access_token, expires_in: "3600" } (valable 1 h, mis en cache ici).
 *    Un appel refusé en 401 (code 42 « Expired credentials ») impose un nouveau jeton.
 * 2. Envoi :
 *    POST https://api.orange.com/smsmessaging/v1/outbound/{senderAddress encodé}/requests
 *    (ex : tel%3A%2B2250000), Authorization: Bearer <jeton>, Content-Type: application/json
 *    { "outboundSMSMessageRequest": { "address": "tel:+225…", "senderAddress": "tel:+2250000",
 *      "senderName": "Eclesify", "outboundSMSTextMessage": { "message": "…" } } }
 *    → 201 Created. Débit maximal : 5 SMS par seconde.
 */
export class OrangeSmsSender implements SmsSender {
  readonly name = 'orange';
  private token?: { value: string; expiresAt: number };
  private pendingToken?: Promise<string>;
  private readonly fetch: FetchFn;
  private readonly now: () => number;

  constructor(private readonly options: OrangeSmsOptions) {
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  /** Jeton en cache s'il est encore valide, sinon un nouveau (une seule demande à la fois). */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now())
      return this.token.value;
    this.pendingToken ??= this.fetchToken().finally(() => {
      this.pendingToken = undefined;
    });
    return this.pendingToken;
  }

  private async fetchToken(): Promise<string> {
    const basic = Buffer.from(
      `${this.options.clientId}:${this.options.clientSecret}`,
    ).toString('base64');
    let res: Response;
    try {
      res = await this.fetch(TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw networkError('orange (jeton)', error);
    }
    if (!res.ok) {
      throw new SmsSendError(
        `orange : jeton refusé (${res.status}) ${await readErrorBody(res)}`,
        isRetryableStatus(res.status),
        res.status,
      );
    }
    const body = (await res.json()) as {
      access_token?: string;
      expires_in?: string | number;
    };
    if (!body.access_token) {
      throw new SmsSendError('orange : réponse de jeton sans access_token');
    }
    const ttlMs = (Number(body.expires_in) || 3600) * 1000;
    this.token = {
      value: body.access_token,
      expiresAt: this.now() + Math.max(0, ttlMs - TOKEN_MARGIN_MS),
    };
    return body.access_token;
  }

  async send(to: string, message: string): Promise<void> {
    const first = await this.post(await this.accessToken(), to, message);
    if (first.status !== 401) return this.check(first);
    // Jeton expiré ou révoqué côté Orange : on en redemande un, une seule fois
    this.token = undefined;
    return this.check(await this.post(await this.accessToken(), to, message));
  }

  private async post(token: string, to: string, message: string) {
    const sender = this.options.sender;
    const url = `${SMS_URL}/${encodeURIComponent(sender)}/requests`;
    try {
      return await this.fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          outboundSMSMessageRequest: {
            address: `tel:${to}`,
            senderAddress: sender,
            ...(this.options.senderName
              ? { senderName: this.options.senderName }
              : {}),
            outboundSMSTextMessage: { message },
          },
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw networkError('orange', error);
    }
  }

  private async check(res: Response): Promise<void> {
    if (res.ok) return;
    throw new SmsSendError(
      `orange : envoi refusé (${res.status}) ${await readErrorBody(res)}`,
      isRetryableStatus(res.status),
      res.status,
    );
  }
}

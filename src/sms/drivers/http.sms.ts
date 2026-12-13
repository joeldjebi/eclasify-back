import {
  FetchFn,
  isRetryableStatus,
  networkError,
  readErrorBody,
  SmsSendError,
  SmsSender,
} from '../sms.types';

export interface HttpSmsOptions {
  url: string;
  token?: string;
  timeoutMs: number;
  fetch?: FetchFn;
}

/**
 * Passerelle HTTP générique, pour brancher rapidement un autre agrégateur
 * (ou un petit service intermédiaire) :
 *    POST SMS_HTTP_URL, Content-Type: application/json,
 *    Authorization: Bearer SMS_HTTP_TOKEN (si défini)
 *    { "to": "+2250700000000", "message": "…" }
 * Toute réponse 2xx vaut succès ; 408, 429 et 5xx sont réessayées.
 */
export class HttpSmsSender implements SmsSender {
  readonly name = 'http';
  private readonly fetch: FetchFn;

  constructor(private readonly options: HttpSmsOptions) {
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async send(to: string, message: string): Promise<void> {
    let res: Response;
    try {
      res = await this.fetch(this.options.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.options.token
            ? { Authorization: `Bearer ${this.options.token}` }
            : {}),
        },
        body: JSON.stringify({ to, message }),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw networkError('http', error);
    }
    if (res.ok) return;
    throw new SmsSendError(
      `http : envoi refusé (${res.status}) ${await readErrorBody(res)}`,
      isRetryableStatus(res.status),
      res.status,
    );
  }
}

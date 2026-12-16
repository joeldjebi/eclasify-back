import { Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PushMessage, PushResult, PushSender } from './push.types';

/** Compte de service Google (extrait du JSON téléchargé depuis la console Firebase). */
export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface FcmOptions {
  projectId?: string;
  /** Chemin du JSON du compte de service */
  serviceAccountFile?: string;
  /** Le même JSON, encodé en base64 */
  serviceAccountJson?: string;
  timeoutMs: number;
  /** Remplaçables dans les tests : aucun test n'appelle Firebase */
  fetchFn?: typeof fetch;
  now?: () => number;
}

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** Lit et vérifie le compte de service ; null si absent ou illisible (la fonction est alors indisponible). */
export function loadServiceAccount(
  options: Pick<FcmOptions, 'serviceAccountFile' | 'serviceAccountJson'>,
  logger?: Logger,
): ServiceAccount | null {
  try {
    let raw: string | undefined;
    if (options.serviceAccountFile) {
      raw = readFileSync(options.serviceAccountFile, 'utf8');
    } else if (options.serviceAccountJson) {
      raw = Buffer.from(options.serviceAccountJson, 'base64').toString('utf8');
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (!parsed.client_email || !parsed.private_key) {
      logger?.warn(
        'Compte de service Firebase invalide : client_email ou private_key manquant.',
      );
      return null;
    }
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
      token_uri: parsed.token_uri,
    };
  } catch (error) {
    // Jamais le contenu du fichier dans les journaux : seulement la nature de l'erreur
    logger?.warn(
      `Compte de service Firebase illisible (${(error as { code?: string }).code ?? (error as Error).name}).`,
    );
    return null;
  }
}

const b64url = (input: Buffer | string) =>
  Buffer.from(input).toString('base64url');

/**
 * Pilote FCM HTTP v1, sans dépendance lourde : jeton OAuth2 obtenu avec le compte de service
 * (JWT signé RS256, mis en cache), puis un POST par appareil. Chaque appel réseau a un délai
 * maximal (PUSH_TIMEOUT_MS).
 */
export class FcmPushSender implements PushSender {
  readonly name = 'fcm';
  private readonly logger = new Logger('Push');
  private readonly account: ServiceAccount | null;
  private readonly projectId: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private cached: { token: string; expiresAt: number } | null = null;
  private pendingToken: Promise<string> | null = null;

  constructor(options: FcmOptions) {
    this.projectId = options.projectId;
    this.timeoutMs = options.timeoutMs;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    this.account = this.projectId
      ? loadServiceAccount(options, this.logger)
      : null;
  }

  get available(): boolean {
    return Boolean(this.projectId && this.account);
  }

  private async accessToken(force = false): Promise<string> {
    if (!force && this.cached && this.cached.expiresAt - 60_000 > this.now()) {
      return this.cached.token;
    }
    // Un seul échange à la fois, même si plusieurs envois partent en parallèle
    this.pendingToken ??= this.fetchAccessToken().finally(() => {
      this.pendingToken = null;
    });
    return this.pendingToken;
  }

  private async fetchAccessToken(): Promise<string> {
    const account = this.account!;
    const uri = account.token_uri ?? DEFAULT_TOKEN_URI;
    const iat = Math.floor(this.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
      JSON.stringify({
        iss: account.client_email,
        scope: SCOPE,
        aud: uri,
        iat,
        exp: iat + 3600,
      }),
    )}`;
    const signature = createSign('RSA-SHA256')
      .update(unsigned)
      .sign(account.private_key)
      .toString('base64url');
    const response = await this.fetchFn(uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Jeton Google refusé (HTTP ${response.status}).`);
    }
    const json = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) throw new Error('Réponse Google sans jeton.');
    this.cached = {
      token: json.access_token,
      expiresAt: this.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  }

  private payload(message: PushMessage) {
    return {
      message: {
        token: message.token,
        notification: {
          title: message.title,
          body: message.body,
          ...(message.imageUrl ? { image: message.imageUrl } : {}),
        },
        data: message.data,
        android: {
          priority: 'HIGH',
          notification: {
            ...(message.imageUrl ? { image: message.imageUrl } : {}),
          },
        },
        apns: {
          payload: { aps: { sound: 'default', 'mutable-content': 1 } },
          ...(message.imageUrl
            ? { fcm_options: { image: message.imageUrl } }
            : {}),
        },
      },
    };
  }

  async send(message: PushMessage): Promise<PushResult> {
    if (!this.available) {
      return {
        ok: false,
        invalidToken: false,
        retryable: false,
        error: 'Firebase non configuré.',
      };
    }
    try {
      let response = await this.post(message, await this.accessToken());
      if (response.status === 401) {
        // Jeton OAuth révoqué avant son expiration : un nouvel échange puis une seule reprise
        response = await this.post(message, await this.accessToken(true));
      }
      if (response.ok) return { ok: true };
      return await this.failure(response);
    } catch (error) {
      const name = (error as Error).name;
      const reason =
        name === 'TimeoutError' || name === 'AbortError'
          ? 'Délai dépassé.'
          : String((error as Error).message ?? error).slice(0, 200);
      return { ok: false, invalidToken: false, retryable: true, error: reason };
    }
  }

  private post(message: PushMessage, accessToken: string): Promise<Response> {
    return this.fetchFn(
      `https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(this.payload(message)),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
  }

  private async failure(response: Response): Promise<PushResult> {
    let status = '';
    let text = '';
    let tokenField = false;
    try {
      const json = (await response.json()) as {
        error?: {
          status?: string;
          message?: string;
          details?: {
            errorCode?: string;
            fieldViolations?: { field?: string }[];
          }[];
        };
      };
      status = json.error?.status ?? '';
      text = json.error?.message ?? '';
      const detail = json.error?.details?.find((d) => d.errorCode);
      if (detail?.errorCode) status = detail.errorCode;
      tokenField = Boolean(
        json.error?.details?.some((d) =>
          d.fieldViolations?.some((v) => v.field?.includes('token')),
        ),
      );
    } catch {
      // Corps absent ou illisible : on s'en tient au code HTTP
    }
    // INVALID_ARGUMENT : jeton à purger seulement s'il est bien le fautif (pas une image ou un lien invalide)
    const invalidToken =
      status === 'UNREGISTERED' ||
      response.status === 404 ||
      (status === 'INVALID_ARGUMENT' &&
        (tokenField || /registration token|not a valid fcm/i.test(text)));
    const retryable =
      !invalidToken &&
      (response.status === 429 ||
        response.status >= 500 ||
        status === 'UNAVAILABLE' ||
        status === 'INTERNAL' ||
        status === 'QUOTA_EXCEEDED');
    return {
      ok: false,
      invalidToken,
      retryable,
      error: `${status || 'HTTP'} ${response.status}`.slice(0, 200),
    };
  }
}

import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { maskCodes, maskPhone, SmsSendError, SmsSender } from '../sms.types';

export interface MtargetSmsOptions {
  /** ex : https://api-public-2.mtarget.fr/messages */
  url: string;
  username: string;
  password: string;
  /** Expéditeur alphanumérique (11 caractères max.) */
  sender: string;
  /** Délai maximal d'un appel, en secondes */
  timeoutSec: number;
  /** false : certificat TLS non vérifié, pour cette seule requête (agent dédié) */
  verifySsl: boolean;
  /** Indicatif utilisé pour un numéro local à 10 chiffres (0700000000) ; 225 par défaut */
  defaultCountryCode?: string;
  /** Attentes entre les tentatives après une erreur réseau (ms) */
  retryDelaysMs?: number[];
}

/** Réponse brute de MTarget. */
interface RawResponse {
  status: number;
  body: string;
}

/** Erreur réseau avant toute réponse (connexion refusée, DNS, coupure…) ; [timeout] : délai dépassé. */
class NetworkFailure extends Error {
  constructor(
    message: string,
    readonly timeout: boolean,
  ) {
    super(message);
  }
}

/** Libellés des codes d'erreur MTarget (doc : developers.mtarget.fr/api-sms). */
const MTARGET_ERRORS: Record<string, string> = {
  '-1': 'authentification refusée',
  '-2': 'numéro destinataire invalide',
  '-3': 'opérateur invalide',
  '-4': 'aucune route définie pour cette destination',
  '-5': 'transaction introuvable',
  '-6': 'paramètre « method » introuvable',
  '-7': "heure d'envoi non autorisée",
  '-8': 'data coding scheme invalide',
  '-9': 'serviceid introuvable',
  '-10': 'message trop long',
  '-11': 'crédit insuffisant',
  '-12': 'paramètre invalide',
  '-13': 'PushAction introuvable',
  '-14': 'limite de messages atteinte',
  '-15': 'PID invalide',
};
/** Erreurs inutiles à réessayer (identifiants, numéro, route, crédit…). */
const FATAL_CODES = new Set(Object.keys(MTARGET_ERRORS));

/**
 * Pilote MTarget (https://developers.mtarget.fr/api-sms) :
 *   POST MTARGET_URL, application/x-www-form-urlencoded (UTF-8),
 *   username, password, msisdn (+2250700000000), msg, sender, uniqueid.
 * Sans « allowunicode », MTarget convertit le texte en alphabet GSM (1 SMS = 160 caractères).
 *
 * Nouvelles tentatives (3 au plus) : seulement après une erreur réseau avant réponse ou un 5xx,
 * avec le même « uniqueid » (MTarget ignore alors un doublon pour ce numéro). Jamais après une
 * réponse de succès, ni après un délai dépassé (la doc déconseille de renvoyer sans réponse).
 *
 * À CONFIRMER (hors doc) : le format exact de la réponse de succès. La doc ne donne que le
 * ticket ; le connecteur Microsoft indique { results: [{ code, msisdn, reason, smscount, ticket }] }.
 * Voir [parseResponse], seul endroit à ajuster.
 */
export class MtargetSmsSender implements SmsSender {
  readonly name = 'mtarget';
  private readonly logger = new Logger('MtargetSms');
  private readonly agent?: https.Agent;
  private readonly delays: number[];

  constructor(private readonly options: MtargetSmsOptions) {
    this.delays = options.retryDelaysMs ?? [500, 2000];
    if (!options.verifySsl) {
      // Agent dédié à ce pilote : jamais NODE_TLS_REJECT_UNAUTHORIZED, qui serait global.
      this.agent = new https.Agent({ rejectUnauthorized: false });
      this.logger.warn(
        'MTARGET_VERIFY_SSL=false : le certificat de MTarget n’est PAS vérifié (risque d’interception). ' +
          'À réserver à un contournement temporaire.',
      );
    }
  }

  /** Agent https dédié (défini seulement si MTARGET_VERIFY_SSL=false). */
  get tlsAgent(): https.Agent | undefined {
    return this.agent;
  }

  async send(to: string, message: string): Promise<void> {
    const msisdn = this.normalize(to);
    const masked = maskPhone(msisdn);
    const uniqueid = randomUUID().replace(/-/g, '');
    const maxAttempts = this.delays.length + 1;
    for (let attempt = 1; ; attempt++) {
      let res: RawResponse;
      try {
        res = await this.post(msisdn, message, uniqueid);
      } catch (error) {
        const failure = error as NetworkFailure;
        this.logger.warn(
          `Échec réseau (tentative ${attempt}/${maxAttempts}) vers ${masked} : ${maskCodes(failure.message)}`,
        );
        if (failure.timeout || attempt >= maxAttempts) {
          throw new SmsSendError(
            `mtarget : ${maskCodes(failure.message)}`,
            false,
          );
        }
        await new Promise((r) => setTimeout(r, this.delays[attempt - 1]));
        continue;
      }
      const error = this.parseResponse(res);
      if (!error) return; // succès : jamais de renvoi
      this.logger.warn(
        `Envoi refusé vers ${masked} : statut ${res.status}, ${error.message}`,
      );
      if (!error.retryable || attempt >= maxAttempts) {
        throw new SmsSendError(`mtarget : ${error.message}`, false, res.status);
      }
      await new Promise((r) => setTimeout(r, this.delays[attempt - 1]));
    }
  }

  /**
   * Numéro au format international : « +225… ». Accepte +225…, 00225…, 225… (12 chiffres) et
   * le format local à 10 chiffres (0700000000).
   */
  normalize(raw: string): string {
    const cc = this.options.defaultCountryCode ?? '225';
    let digits = raw.replace(/[\s().-]/g, '');
    if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
    if (!digits.startsWith('+')) {
      if (/^0\d{9}$/.test(digits)) digits = `+${cc}${digits}`;
      else digits = `+${digits}`;
    }
    if (!/^\+[1-9]\d{7,14}$/.test(digits)) {
      throw new SmsSendError('mtarget : numéro invalide', false);
    }
    return digits;
  }

  /**
   * Interprète la réponse. Renvoie null en cas de succès, sinon l'erreur.
   * PARTIE À CONFIRMER auprès de MTarget : succès = HTTP 2xx sans code d'erreur négatif
   * (codes -1 à -15 de la doc) ; corps JSON { results: [{ code, reason, ticket }] }
   * ou, à défaut, texte brut.
   */
  private parseResponse(
    res: RawResponse,
  ): { message: string; retryable: boolean } | null {
    const text = res.body.trim();
    let code: string | undefined;
    let reason: string | undefined;
    try {
      const json: unknown = JSON.parse(text);
      const first = (
        Array.isArray((json as { results?: unknown }).results)
          ? (json as { results: unknown[] }).results[0]
          : json
      ) as { code?: unknown; reason?: unknown } | undefined;
      if (typeof first?.code === 'string' || typeof first?.code === 'number')
        code = String(first.code);
      if (first && typeof first.reason === 'string') reason = first.reason;
    } catch {
      const m = /^(-\d+)\b/.exec(text);
      if (m) code = m[1];
    }
    const known = code ? MTARGET_ERRORS[code] : undefined;
    if (
      res.status >= 200 &&
      res.status < 300 &&
      !(code && code.startsWith('-'))
    )
      return null;
    const detail = [
      code ? `code ${code}` : '',
      known ?? '',
      reason ? maskCodes(reason).slice(0, 200) : '',
    ]
      .filter(Boolean)
      .join(', ');
    const message = detail || `réponse ${res.status}`;
    const retryable =
      !(code && FATAL_CODES.has(code)) &&
      (res.status === 429 || res.status === 408 || res.status >= 500);
    return { message, retryable };
  }

  private post(
    msisdn: string,
    msg: string,
    uniqueid: string,
  ): Promise<RawResponse> {
    const { url, username, password, sender, timeoutSec } = this.options;
    const body = new URLSearchParams({
      username,
      password,
      msisdn,
      msg,
      sender,
      uniqueid,
    }).toString();
    const target = new URL(url);
    const secure = target.protocol === 'https:';
    return new Promise<RawResponse>((resolve, reject) => {
      const req = (secure ? https : http).request(
        target,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'Content-Length': Buffer.byteLength(body),
            Accept: 'application/json',
          },
          ...(secure && this.agent ? { agent: this.agent } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8').slice(0, 2000),
            }),
          );
          res.on('error', (e) => reject(new NetworkFailure(e.message, false)));
        },
      );
      req.setTimeout(timeoutSec * 1000, () => {
        req.destroy(new NetworkFailure('délai dépassé', true));
      });
      req.on('error', (e) =>
        reject(
          e instanceof NetworkFailure
            ? e
            : new NetworkFailure(
                (e as NodeJS.ErrnoException).code ?? e.message,
                false,
              ),
        ),
      );
      req.end(body);
    });
  }
}

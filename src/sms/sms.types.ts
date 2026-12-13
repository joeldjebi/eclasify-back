/** Fonction fetch injectable (remplacée par un double dans les tests). */
export type FetchFn = typeof fetch;

/**
 * Pilote d'envoi de SMS, indépendant du fournisseur.
 * [send] lève une [SmsSendError] en cas d'échec ; l'appelant gère les nouvelles tentatives.
 */
export interface SmsSender {
  /** Nom du pilote (journaux, audit) */
  readonly name: string;
  /** [to] : numéro au format international E.164, ex : +2250700000000 */
  send(to: string, message: string): Promise<void>;
}

/** Jeton d'injection du pilote actif (choisi par SMS_DRIVER). */
export const SMS_SENDER = Symbol('SMS_SENDER');

export class SmsSendError extends Error {
  constructor(
    message: string,
    /** false : inutile de réessayer (requête refusée, identifiants faux…) */
    readonly retryable = true,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SmsSendError';
  }
}

/** Masque un numéro pour les journaux : +225070•••••44. */
export function maskPhone(phone: string): string {
  if (phone.length <= 6) return '•'.repeat(phone.length);
  return `${phone.slice(0, 7)}${'•'.repeat(Math.max(0, phone.length - 9))}${phone.slice(-2)}`;
}

/** Masque les suites de 4 chiffres ou plus (codes) d'un message. */
export function maskCodes(message: string): string {
  return message.replace(/\d{4,}/g, (m) => '•'.repeat(m.length));
}

/** Lit le corps d'une réponse en erreur, tronqué (sans jamais lever). */
export async function readErrorBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '';
  }
}

/** Erreur réseau ou délai dépassé → SmsSendError réessayable. */
export function networkError(driver: string, error: unknown): SmsSendError {
  const reason =
    error instanceof Error
      ? error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'délai dépassé'
        : error.message
      : String(error);
  return new SmsSendError(`${driver} : ${reason}`, true);
}

/** 408, 429 et 5xx : réessayables ; les autres 4xx ne le sont pas. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

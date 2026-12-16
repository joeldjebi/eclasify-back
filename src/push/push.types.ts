/** Notification à remettre à un appareil. */
export interface PushMessage {
  /** Jeton FCM de l'appareil */
  token: string;
  title: string;
  body: string;
  /** Image facultative (URL https) */
  imageUrl?: string;
  /** Données envoyées à l'app (valeurs en texte, contrainte de FCM) : type, route, campaignId */
  data: Record<string, string>;
}

/** Résultat d'un envoi : jamais d'exception pour un échec « normal » de remise. */
export type PushResult =
  | { ok: true }
  | {
      ok: false;
      /** Jeton refusé par FCM (UNREGISTERED / INVALID_ARGUMENT sur le jeton) : à purger */
      invalidToken: boolean;
      /** Panne passagère (réseau, 429, 5xx) : l'envoi peut être retenté */
      retryable: boolean;
      error: string;
    };

export interface PushSender {
  /** Nom du pilote (log, fcm) */
  readonly name: string;
  /** false : identifiants Firebase manquants ou illisibles (fonction indisponible) */
  readonly available: boolean;
  send(message: PushMessage): Promise<PushResult>;
}

export const PUSH_SENDER = Symbol('PUSH_SENDER');

import { PaymentProvider as ProviderCode } from '../../generated/prisma/client';
import type { ParsedNotification } from '../fineopay.adapter';

export { ProviderCode };

/** Type d'un canal de paiement proposé au fidèle (détermine les frais de service). */
export type ChannelType = 'mobile_money' | 'card';

export interface PaymentChannel {
  code: string;
  name: string;
  type: ChannelType;
}

export interface CreatePaymentInput {
  /** Notre référence (merchantReference / syncRef) */
  reference: string;
  /** Montant TOTAL payé par le fidèle */
  amount: number;
  currency: string;
  /** ISO 3166-1 alpha-2 du pays */
  countryIso2?: string;
  description: string;
  /** Page de retour du navigateur (succès) */
  returnUrl: string;
  /** Page de retour en cas d'échec ou d'abandon (par défaut returnUrl) */
  failedUrl?: string;
  /** Notification serveur (agrégateurs dont l'adresse se donne par paiement) */
  callbackUrl: string;
  /** Canal choisi (agrégateurs avec choix avant paiement) */
  channel?: string;
  payer: { name?: string; phone?: string; email?: string };
}

export interface CreatePaymentResult {
  /** Page de paiement à ouvrir, si l'agrégateur en fournit une */
  checkoutUrl?: string;
  /** Identifiant de la transaction (ou du lien) chez l'agrégateur */
  providerReference?: string;
  partnerTransactionId?: string;
  /** Données à montrer au fidèle quand il n'y a pas de page (ex. code USSD) */
  validationData?: { method: string; data: string }[];
  providerFee?: number;
}

export interface ProviderBalance {
  currency: string;
  available: number;
  ledger?: number;
  updatedAt?: string;
}

export interface NotificationRequest {
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, unknown>;
  /** Corps JSON déjà analysé */
  body: unknown;
  /** Corps brut tel que reçu (si disponible) : base exacte des signatures */
  rawBody?: string;
}

/**
 * Agrégateur de paiement. Un pays en active un seul ; un paiement se termine toujours avec
 * l'agrégateur qui l'a créé. AUCUNE méthode n'envoie d'argent : les retraits restent manuels.
 */
export interface PaymentProvider {
  readonly code: ProviderCode;
  /** Vrai si la configuration (clés, adresses) est complète */
  isConfigured(): boolean;
  /** Vrai si le fidèle doit choisir un canal avant de payer */
  readonly requiresChannel: boolean;
  /** Crée le paiement ; lève une erreur si l'agrégateur refuse ou ne répond pas */
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  /** Lit l'état d'un paiement chez l'agrégateur */
  fetchStatus(providerReference: string): Promise<ParsedNotification>;
  /** Analyse une notification reçue */
  parseNotification(body: unknown): ParsedNotification;
  /** Vrai si la notification est authentique (jeton, signature) */
  authenticateNotification(req: NotificationRequest): boolean;
  /** Solde chez l'agrégateur, en lecture seule ; null si non pris en charge */
  getBalances(): Promise<ProviderBalance[] | null>;
  /** Canaux ACTIFS proposables au fidèle ([] si l'agrégateur n'en expose pas) */
  listChannels(countryIso2?: string): Promise<PaymentChannel[]>;
  /** Vrai si l'agrégateur encaisse dans cette devise (ISO 4217) ; absent = toutes */
  supportsCurrency?(currencyCode: string): boolean;
}

/** « XOF, xaf » → ['XOF', 'XAF'] ; « * » → ['*'] (toutes) ; vide ou absent → [fallback]. */
export function parseCurrencies(
  raw: string | undefined | null,
  fallback = 'XOF',
): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter((c) => c === '*' || /^[A-Z]{3}$/.test(c));
  return list.length ? list : [fallback];
}

/** Erreur d'un agrégateur dont le message peut être montré tel quel au fidèle (en français). */
export class ProviderUserError extends Error {
  constructor(
    readonly userMessage: string,
    readonly httpStatus: number,
    readonly providerCode?: string,
  ) {
    super(providerCode ?? userMessage);
  }
}

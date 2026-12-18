import { createHmac } from 'node:crypto';
import { normalizeStatus, ParsedNotification } from '../fineopay.adapter';
import { safeEqual } from '../callback-token';
import {
  ChannelType,
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentChannel,
  ProviderBalance,
} from './payment-provider';

/**
 * Adaptateur FineoPay PSP : tout ce qui dépend de la forme de l'API PSP est ici
 * (documentation : https://psp-doc.fineopay.com/documentation). Réponses lues avec tolérance :
 * la forme de `GET /payments/{id}/status` n'est pas documentée.
 */

type Json = Record<string, unknown>;

const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim()
    ? v.trim()
    : typeof v === 'number' && Number.isFinite(v)
      ? String(v)
      : undefined;

const money = (v: unknown): number | undefined => {
  const t = text(v);
  if (t === undefined) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** Première valeur trouvée à la racine, dans `data`, `data.transaction` puis `payment`. */
function pick(body: unknown, keys: string[]): unknown {
  const root = obj(body);
  const data = obj(root.data);
  for (const scope of [
    root,
    data,
    obj(data.transaction),
    obj(data.payment),
    obj(root.payment),
  ]) {
    for (const k of keys) {
      if (scope[k] !== undefined && scope[k] !== null) return scope[k];
    }
  }
  return undefined;
}

// ── Création ───────────────────────────────────────────────

/** Corps de `POST /payments/initiate` (workflow in_app : le fidèle valide sur la page ou son téléphone). */
export function buildInitiateBody(
  input: CreatePaymentInput,
): Record<string, unknown> {
  const customer: Record<string, string> = {};
  if (input.payer.phone) customer.phoneNumber = input.payer.phone;
  if (input.payer.email) customer.email = input.payer.email;
  if (input.payer.name) customer.name = input.payer.name;
  return {
    merchantReference: input.reference,
    amount: input.amount,
    currency: input.currency,
    channel: input.channel,
    ...(input.countryIso2 ? { country: input.countryIso2 } : {}),
    customer,
    description: input.description,
    metadata: { source: 'eclesify' },
    workflow: 'in_app',
    successRedirectUrl: input.returnUrl,
    failedRedirectUrl: input.failedUrl ?? input.returnUrl,
  };
}

/** Lit la réponse 201 : transactionId obligatoire ; lien de validation https s'il y en a un. */
export function parseInitiateResponse(
  body: unknown,
): CreatePaymentResult | null {
  const transactionId = text(pick(body, ['transactionId']));
  if (!transactionId) return null;
  const rawValidation = pick(body, ['validationData']);
  const validation = (Array.isArray(rawValidation) ? rawValidation : [])
    .map((v) => ({
      method: text(obj(v).method) ?? '',
      data: text(obj(v).data) ?? '',
    }))
    .filter((v) => v.method && v.data);
  const link = validation.find(
    (v) => v.method.toLowerCase() === 'link' && /^https:\/\/\S+$/i.test(v.data),
  );
  return {
    providerReference: transactionId,
    partnerTransactionId: text(pick(body, ['partnerTransactionId'])),
    checkoutUrl: link?.data,
    validationData: validation.filter((v) => v !== link),
    providerFee: money(pick(body, ['fees', 'fee'])),
  };
}

// ── Statut et webhook ──────────────────────────────────────

export interface PspNotification extends ParsedNotification {
  event?: string;
  partnerTransactionId?: string;
}

const EVENT_STATUS: Record<string, ParsedNotification['status']> = {
  'payment.completed': 'SUCCEEDED',
  'payment.failed': 'FAILED',
  'payment.cancelled': 'FAILED',
  'payment.initiated': 'PENDING',
};

/** Lit le détail d'un paiement (`GET /payments/{id}/status`) ou un webhook `payment.*`. */
export function parsePspNotification(body: unknown): PspNotification {
  const event = text(pick(body, ['event']))?.toLowerCase();
  const rawStatus = text(pick(body, ['status', 'state']));
  const fromEvent = event ? EVENT_STATUS[event] : undefined;
  const fee = money(pick(body, ['fees', 'fee']));
  return {
    event,
    reference: text(pick(body, ['merchantReference', 'merchant_reference'])),
    status: fromEvent ?? normalizeStatus(rawStatus),
    rawStatus: rawStatus ?? event,
    amount: money(pick(body, ['amount'])),
    currency: text(pick(body, ['currency']))?.toUpperCase(),
    providerReference: text(pick(body, ['transactionId', 'transaction_id'])),
    partnerTransactionId: text(pick(body, ['partnerTransactionId'])),
    providerFee: fee !== undefined && fee >= 0 ? fee : undefined,
    reason: text(pick(body, ['reason', 'message', 'failureReason'])),
  };
}

/** Données du webhook conservées : liste blanche (jamais le numéro du client ni de données de carte). */
export function sanitizePspNotification(n: PspNotification): Json {
  return {
    event: n.event ?? null,
    status: n.rawStatus ?? null,
    amount: n.amount ?? null,
    currency: n.currency ?? null,
    transactionId: n.providerReference ?? null,
    reason: n.reason?.slice(0, 200) ?? null,
  };
}

// ── Signature ──────────────────────────────────────────────

export function hmacSha256Hex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * Signature `sha256=<hex>` : HMAC-SHA256 du `JSON.stringify(payload)`. Incertitude : la
 * documentation ne dit pas si le payload inclut le champ `signature` ; les DEUX variantes sont
 * acceptées (sans le champ, puis avec). Le préfixe `sha256=` est facultatif. Comparaison à temps constant.
 */
export function verifyPspSignature(
  payload: unknown,
  secret: string | undefined,
  presented?: string,
  rawBody?: string,
): boolean {
  const body = obj(payload);
  const sig = (presented ?? text(body.signature) ?? '')
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase();
  if (!secret || !sig) return false;
  const { signature: _omit, ...withoutSignature } = body;
  void _omit;
  // Corps brut d'abord (octets exacts reçus), puis JSON re-sérialisé en repli
  const candidates = [
    ...(rawBody ? [rawBody] : []),
    JSON.stringify(withoutSignature),
    JSON.stringify(body),
  ].map((s) => hmacSha256Hex(secret, s));
  return candidates.some((c) => safeEqual(c, sig));
}

// ── Canaux, solde ──────────────────────────────────────────

/** Canaux proposés si `GET /channels` est injoignable (actifs en sandbox). */
export const DEFAULT_CHANNELS: PaymentChannel[] = [
  { code: 'orange_money', name: 'Orange Money', type: 'mobile_money' },
  { code: 'mtn_momo', name: 'MTN MoMo', type: 'mobile_money' },
  { code: 'moov_money', name: 'Moov Money', type: 'mobile_money' },
  { code: 'wave', name: 'Wave', type: 'mobile_money' },
];

const CARD_CODES = new Set(['visa', 'mastercard']);

export function channelTypeOf(
  code: string,
  type: string | undefined,
): ChannelType | null {
  const t = (type ?? '').toLowerCase();
  if (t === 'mobile_money') return 'mobile_money';
  if (['card', 'cards', 'credit_card', 'debit_card'].includes(t)) return 'card';
  if (!t && CARD_CODES.has(code.toLowerCase())) return 'card';
  if (CARD_CODES.has(code.toLowerCase()) && t !== 'bank') return 'card';
  return null;
}

/** Canaux ACTIFS de type Mobile Money ou carte (banque, interne… exclus). */
export function parseChannels(body: unknown): PaymentChannel[] {
  const root = obj(body);
  const data = obj(root.data);
  const list = Array.isArray(data.channels)
    ? data.channels
    : Array.isArray(root.data)
      ? root.data
      : Array.isArray(root.channels)
        ? root.channels
        : [];
  const out: PaymentChannel[] = [];
  for (const c of list) {
    const o = obj(c);
    const code = text(o.code);
    if (!code || o.isActive !== true) continue;
    const type = channelTypeOf(code, text(o.type));
    if (!type) continue;
    out.push({ code, name: text(o.name) ?? code, type });
  }
  return out;
}

export function parseBalances(body: unknown): ProviderBalance[] {
  const data = obj(body).data;
  const list = Array.isArray(data) ? data : [];
  const out: ProviderBalance[] = [];
  for (const b of list) {
    const o = obj(b);
    const currency = text(o.currency)?.toUpperCase();
    const available = money(o.available);
    if (!currency || available === undefined) continue;
    out.push({
      currency,
      available,
      ledger: money(o.ledger),
      updatedAt: text(o.updatedAt),
    });
  }
  return out;
}

// ── Erreurs ────────────────────────────────────────────────

/** Code d'erreur → message lisible (français) et statut HTTP. */
export const PSP_ERRORS: Record<string, { message: string; status: number }> = {
  INVALID_API_KEY: {
    message:
      'Le paiement n’est pas disponible pour le moment. Réessayez dans un instant.',
    status: 503,
  },
  MISSING_ENVIRONMENT_HEADER: {
    message:
      'Le paiement n’est pas disponible pour le moment. Réessayez dans un instant.',
    status: 503,
  },
  WORKFLOW_REQUIRED: {
    message:
      'Le paiement n’est pas disponible pour le moment. Réessayez dans un instant.',
    status: 503,
  },
  INSUFFICIENT_FUNDS: {
    message: 'Solde insuffisant sur ce compte de paiement.',
    status: 400,
  },
  TRANSACTION_LIMIT_EXCEEDED: {
    message:
      'Ce montant dépasse la limite autorisée pour ce moyen de paiement.',
    status: 400,
  },
  CHANNEL_UNAVAILABLE: {
    message:
      'Ce moyen de paiement n’est pas disponible pour le moment. Choisissez-en un autre.',
    status: 400,
  },
  DUPLICATE_TRANSACTION_ID: {
    message: 'Ce paiement a déjà été envoyé. Vérifiez votre historique.',
    status: 409,
  },
  INVALID_PHONE_NUMBER: {
    message:
      'Le numéro de téléphone est invalide pour ce moyen de paiement. Vérifiez votre numéro.',
    status: 400,
  },
  UNSUPPORTED_CURRENCY: {
    message: 'Cette devise n’est pas acceptée par ce moyen de paiement.',
    status: 400,
  },
};

/** Code d'erreur PSP contenu dans une réponse d'erreur (`error.code`, `code` ou `error`). */
export function pspErrorCode(body: unknown): string | undefined {
  const root = obj(body);
  const e = root.error;
  const code = text(obj(e).code) ?? text(root.code) ?? text(e);
  return code && PSP_ERRORS[code.toUpperCase()] ? code.toUpperCase() : code;
}

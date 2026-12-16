/**
 * Adaptateur FineoPay : TOUT ce qui dépend de la forme exacte de l'API FineoPay est ici.
 *
 * La documentation de FineoPay n'est pas publique (voir docs/fineopay-a-confirmer.md) : les noms
 * de champs ci-dessous sont la forme la plus probable, et la lecture des réponses est tolérante
 * (plusieurs noms possibles). Une fois la documentation confirmée, seul ce fichier change.
 */

export type ProviderStatus = 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'UNKNOWN';

export interface CheckoutInput {
  businessCode: string;
  amount: number;
  currency: string;
  reference: string;
  description: string;
  returnUrl: string;
  callbackUrl: string;
  payer: { name?: string; phone?: string; email?: string };
}

/** En-têtes d'authentification : la clé API est envoyée de deux façons usuelles (voir le fichier « à confirmer »). */
export function authHeaders(
  apiKey: string,
  businessCode: string,
): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    'x-api-key': apiKey,
    'x-business-code': businessCode,
  };
}

/** Corps JSON de la création d'un lien de paiement. */
export function buildCheckoutBody(
  input: CheckoutInput,
): Record<string, unknown> {
  const payer = Object.fromEntries(
    Object.entries({
      name: input.payer.name,
      phone: input.payer.phone,
      email: input.payer.email,
    }).filter(([, v]) => !!v),
  );
  return {
    businessCode: input.businessCode,
    amount: input.amount,
    currency: input.currency,
    reference: input.reference,
    description: input.description,
    returnUrl: input.returnUrl,
    callbackUrl: input.callbackUrl,
    ...(Object.keys(payer).length > 0 ? { customer: payer } : {}),
  };
}

type Json = Record<string, unknown>;

function asObject(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

/** Première valeur texte ou numérique trouvée, à la racine puis dans `data`. */
function pick(body: unknown, keys: string[]): string | undefined {
  const root = asObject(body);
  for (const scope of [root, asObject(root.data), asObject(root.payment)]) {
    for (const k of keys) {
      const v = scope[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    }
  }
  return undefined;
}

export interface CheckoutResult {
  paymentUrl: string;
  providerReference?: string;
}

/** Lit la réponse de création : URL de paiement (obligatoire) et identifiant de transaction. */
export function parseCheckoutResponse(body: unknown): CheckoutResult | null {
  const paymentUrl = pick(body, [
    'checkoutUrl',
    'checkoutLink',
    'checkout_url',
    'checkout_link',
    'paymentUrl',
    'payment_url',
    'paymentLink',
    'payment_link',
    'url',
    'link',
  ]);
  if (!paymentUrl || !/^https:\/\/\S+$/i.test(paymentUrl)) return null;
  return {
    paymentUrl,
    providerReference: pick(body, [
      'transactionId',
      'transaction_id',
      'id',
      'checkoutId',
      'checkout_id',
    ]),
  };
}

const SUCCESS = new Set([
  'SUCCESS',
  'SUCCEEDED',
  'SUCCESSFUL',
  'PAID',
  'COMPLETED',
  'COMPLETE',
  'APPROVED',
  'CONFIRMED',
]);
const FAILURE = new Set([
  'FAILED',
  'FAILURE',
  'DECLINED',
  'REJECTED',
  'ERROR',
  'CANCELLED',
  'CANCELED',
  'EXPIRED',
  'ABANDONED',
]);
const WAITING = new Set(['PENDING', 'PROCESSING', 'INITIATED', 'CREATED']);

export function normalizeStatus(raw: string | undefined): ProviderStatus {
  const s = (raw ?? '').trim().toUpperCase();
  if (SUCCESS.has(s)) return 'SUCCEEDED';
  if (FAILURE.has(s)) return 'FAILED';
  if (WAITING.has(s)) return 'PENDING';
  return 'UNKNOWN';
}

export interface ParsedNotification {
  reference?: string;
  status: ProviderStatus;
  rawStatus?: string;
  amount?: number;
  currency?: string;
  providerReference?: string;
  reason?: string;
}

/** Lit une notification (callback) ou la réponse d'une vérification de statut. */
export function parseNotification(body: unknown): ParsedNotification {
  const rawStatus = pick(body, [
    'status',
    'state',
    'paymentStatus',
    'payment_status',
  ]);
  const amountText = pick(body, [
    'amount',
    'total',
    'paidAmount',
    'paid_amount',
  ]);
  const amount = amountText === undefined ? undefined : Number(amountText);
  return {
    reference: pick(body, [
      'reference',
      'merchantReference',
      'merchant_reference',
      'orderId',
      'order_id',
      'externalReference',
      'external_reference',
    ]),
    status: normalizeStatus(rawStatus),
    rawStatus,
    amount:
      amount !== undefined && Number.isFinite(amount) ? amount : undefined,
    currency: pick(body, ['currency', 'currencyCode'])?.toUpperCase(),
    providerReference: pick(body, [
      'transactionId',
      'transaction_id',
      'id',
      'checkoutId',
    ]),
    reason: pick(body, [
      'reason',
      'message',
      'failureReason',
      'failure_reason',
    ]),
  };
}

/**
 * Données conservées de la notification : liste blanche, JAMAIS de données de carte
 * (numéro, CVV, expiration, titulaire…) même si FineoPay en envoyait.
 */
export function sanitizeNotification(n: ParsedNotification): Json {
  return {
    status: n.rawStatus ?? null,
    amount: n.amount ?? null,
    currency: n.currency ?? null,
    transactionId: n.providerReference ?? null,
    reason: n.reason?.slice(0, 200) ?? null,
  };
}

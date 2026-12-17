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

/**
 * En-têtes d'authentification, vérifiés sur l'API FineoPay le 16/12/2026 : `businessCode` et `apiKey`
 * (sans préfixe « x- » ; `Authorization: Bearer` et `X-API-Key` sont refusés : « Identifiants requis »).
 */
export function authHeaders(
  apiKey: string,
  businessCode: string,
): Record<string, string> {
  return { businessCode, apiKey };
}

/**
 * Corps JSON de la création d'un lien de paiement (`POST …/checkout-link`), vérifié le 16/12/2026
 * en relisant le lien créé (`GET /business/checkout/index`) : FineoPay enregistre `title`
 * (obligatoire), `description`, `amount`, `syncRef` (notre référence), `redirectUrl`, `autoRedirect`
 * et `callbackUrl`. Il IGNORE sans erreur les autres champs (`reference`, `returnUrl`, `currency`,
 * `customer`…) : la devise est celle du compte marchand (XOF), le payeur se saisit sur la page.
 */
export function buildCheckoutBody(
  input: CheckoutInput,
): Record<string, unknown> {
  return {
    title: input.description,
    description: input.description,
    amount: input.amount,
    syncRef: input.reference,
    redirectUrl: input.returnUrl,
    autoRedirect: true,
    callbackUrl: input.callbackUrl,
  };
}

type Json = Record<string, unknown>;

function asObject(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

/** Première valeur texte ou numérique trouvée, à la racine puis dans `data`. */
function pick(body: unknown, keys: string[]): string | undefined {
  const root = asObject(body);
  const data = asObject(root.data);
  for (const scope of [
    root,
    data,
    asObject(data.transaction),
    asObject(root.payment),
  ]) {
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
    // Réponse réelle : { data: { checkoutLink, linkCode } }
    providerReference: pick(body, [
      'linkCode',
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
  /** Notre référence (syncRef) */
  reference?: string;
  status: ProviderStatus;
  rawStatus?: string;
  amount?: number;
  /** `fees` de FineoPay (callback et détail d'une transaction). Sens non confirmé (voir docs/fineopay-a-confirmer.md) : suivi seulement */
  providerFee?: number;
  currency?: string;
  /** Référence de la transaction FineoPay (TRX…) ; à défaut, identifiant du lien */
  providerReference?: string;
  /** Code du lien de paiement (paylinkCode), enregistré à la création */
  linkCode?: string;
  /** cashin (encaissement) ou cashout (retrait), dans le détail d'une transaction */
  direction?: string;
  /** Adresse de retour du lien payé (payLink.redirectUrl), dans le détail d'une transaction */
  redirectUrl?: string;
  reason?: string;
}

/**
 * Lit une notification (callback) ou le détail d'une transaction (`GET /transactions/{reference}`).
 *
 * Callback documenté par FineoPay (devsandbox.fineopay.com) : `{ syncRef, title, paylinkCode,
 * reference: "TRX…", clientAccount, amount, fees, status: "success" | "failed", data: {…} }`, sans
 * jeton ni signature. Détail d'une transaction : `{ data: { transaction: { reference, amount, fees,
 * direction, status, payLink: { title, redirectUrl } } } }`. `amount` est le montant de base (hors frais).
 */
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
  const feesText = pick(body, ['fees']);
  const fees = feesText === undefined ? undefined : Number(feesText);
  const syncRef = pick(body, ['syncRef', 'sync_ref']);
  // Avec un syncRef, « reference » est celle de la transaction FineoPay (TRX…)
  const fineopayRef = pick(body, ['reference']);
  const root = asObject(body);
  const tx = asObject(asObject(root.data).transaction);
  const payLink = asObject((Object.keys(tx).length ? tx : root).payLink);
  const redirectUrl =
    typeof payLink.redirectUrl === 'string' ? payLink.redirectUrl : undefined;
  return {
    reference:
      syncRef ??
      pick(body, [
        'merchantReference',
        'merchant_reference',
        'orderId',
        'order_id',
        'externalReference',
        'external_reference',
      ]) ??
      (Object.keys(tx).length ? undefined : fineopayRef),
    status: normalizeStatus(rawStatus),
    rawStatus,
    amount:
      amount !== undefined && Number.isFinite(amount) ? amount : undefined,
    providerFee:
      fees !== undefined && Number.isFinite(fees) && fees >= 0
        ? fees
        : undefined,
    currency: pick(body, ['currency', 'currencyCode'])?.toUpperCase(),
    providerReference:
      syncRef || Object.keys(tx).length
        ? fineopayRef
        : pick(body, ['transactionId', 'transaction_id', 'id', 'checkoutId']),
    linkCode: pick(body, ['paylinkCode', 'linkCode']),
    direction: pick(body, ['direction'])?.toLowerCase(),
    redirectUrl,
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
    fees: n.providerFee ?? null,
    currency: n.currency ?? null,
    transactionId: n.providerReference ?? null,
    reason: n.reason?.slice(0, 200) ?? null,
  };
}

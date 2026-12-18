import { Prisma } from '../generated/prisma/client';
import { StorageService } from '../storage/storage.service';
import { isExternalImageRef } from '../common/external-image/external-image';
import { signPickupToken } from './shop-rules';

export const num = (v: Prisma.Decimal | number | null | undefined): number =>
  v === null || v === undefined ? 0 : Number(v);

/** Une photo : lien externe tel quel, clé de stockage → lien de lecture temporaire. */
export function imageLink(
  storage: StorageService,
  ref: string,
): Promise<string> {
  return isExternalImageRef(ref)
    ? Promise.resolve(ref)
    : storage.signedUrl(ref);
}

/** Photos : clés de stockage ou liens externes (la première est la principale). */
export async function imageUrls(
  storage: StorageService,
  keys: string[],
): Promise<string[]> {
  return Promise.all(keys.map((k) => imageLink(storage, k)));
}

export async function mainImageUrl(
  storage: StorageService,
  keys: string[],
): Promise<string | null> {
  return keys.length ? imageLink(storage, keys[0]) : null;
}

/** Vue d'une commande pour l'acheteur ; pickupCode/pickupToken seulement si PAID ou READY. */
export const ORDER_INCLUDE = {
  items: true,
  organization: {
    select: {
      id: true,
      name: true,
      slug: true,
      country: { select: { currencySymbol: true, currencyDecimals: true } },
    },
  },
  branch: { select: { id: true, name: true, city: true, address: true } },
  payment: {
    select: {
      status: true,
      reference: true,
      checkoutUrl: true,
      provider: true,
      channel: true,
      validationData: true,
      expiresAt: true,
      receiptNumber: true,
      failureReason: true,
      feeBearer: true,
      providerFeesPaidBy: true,
    },
  },
  buyer: {
    select: { id: true, firstName: true, lastName: true, phone: true },
  },
} satisfies Prisma.OrderInclude;

export type OrderRow = Prisma.OrderGetPayload<{
  include: typeof ORDER_INCLUDE;
}>;

/**
 * Vue d'une commande. Acheteur (`audience: 'buyer'`) : pickupCode et pickupToken (QR) seulement si
 * PAID ou READY, lien de paiement tant que la commande est en attente. Ministère (`'staff'`) :
 * jamais le code (le comptoir le saisit ou scanne le QR), mais l'acheteur.
 */
export async function presentOrder(
  row: OrderRow,
  deps: { storage: StorageService; secret: string },
  audience: 'buyer' | 'staff',
) {
  const showCode =
    audience === 'buyer' &&
    row.pickupCode !== null &&
    (row.status === 'PAID' || row.status === 'READY');
  const symbol = row.organization.country.currencySymbol;
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    organization: {
      id: row.organization.id,
      name: row.organization.name,
      slug: row.organization.slug,
    },
    branch: row.branch,
    items: await Promise.all(
      row.items.map(async (i) => ({
        id: i.id,
        productId: i.productId,
        variantId: i.variantId,
        productTitle: i.productTitle,
        variantName: i.variantName,
        image: i.image ? await imageLink(deps.storage, i.image) : null,
        unitPrice: num(i.unitPrice),
        quantity: i.quantity,
        lineTotal: num(i.lineTotal),
      })),
    ),
    subtotal: num(row.subtotal),
    serviceFee: num(row.serviceFee),
    total: num(row.total),
    feeBearer: row.payment.feeBearer,
    providerFeesPaidByPayer: row.payment.providerFeesPaidBy === 'PAYER',
    currencyCode: row.currencyCode,
    currencySymbol: symbol,
    currencyDecimals: row.organization.country.currencyDecimals,
    paymentStatus: row.payment.status,
    receiptNumber: row.payment.receiptNumber,
    checkoutUrl:
      audience === 'buyer' && row.status === 'PENDING_PAYMENT'
        ? row.payment.checkoutUrl
        : null,
    provider: row.payment.provider,
    channel: row.payment.channel,
    validationData:
      audience === 'buyer' && row.status === 'PENDING_PAYMENT'
        ? (row.payment.validationData ?? null)
        : null,
    reservedUntil: row.reservedUntil,
    createdAt: row.createdAt,
    paidAt: row.paidAt,
    readyAt: row.readyAt,
    pickedUpAt: row.pickedUpAt,
    cancelledAt: row.cancelledAt,
    cancelReason: audience === 'buyer' ? null : row.cancelReason,
    pickupCode: showCode ? row.pickupCode : null,
    pickupToken:
      showCode && row.pickupCode
        ? signPickupToken(deps.secret, row.id, row.pickupCode)
        : null,
    ...(audience === 'staff'
      ? {
          buyer: {
            id: row.buyer.id,
            firstName: row.buyer.firstName,
            lastName: row.buyer.lastName,
            phone: row.buyer.phone,
          },
        }
      : {}),
  };
}

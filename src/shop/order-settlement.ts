import { OrderStatus, PaymentStatus, Prisma } from '../generated/prisma/client';
import { newPickupCode } from './shop-rules';

/**
 * Règles de stock d'une commande, SANS dépendance Nest : appelées par le callback de paiement
 * (succès, échec) et par l'expiration. Toutes les transitions sont conditionnelles sur le statut
 * (updateMany) : un stock n'est libéré ou confirmé qu'UNE fois, même avec deux notifications
 * simultanées ou deux instances.
 */

type Tx = Prisma.TransactionClient;

interface ItemRef {
  variantId: string;
  quantity: number;
}

/** Rend le stock d'une commande réservée : quantity += q, reserved −= q (par ligne). */
async function giveBack(
  tx: Tx,
  branchId: string,
  items: ItemRef[],
): Promise<void> {
  for (const it of items) {
    await tx.productStock.updateMany({
      where: {
        variantId: it.variantId,
        branchId,
        reserved: { gte: it.quantity },
      },
      data: {
        quantity: { increment: it.quantity },
        reserved: { decrement: it.quantity },
      },
    });
  }
}

/**
 * La commande liée à ce paiement n'est plus payable (paiement échoué ou expiré) : PENDING_PAYMENT →
 * CANCELLED / EXPIRED et stock rendu, une seule fois. Renvoie true si la commande a été libérée.
 */
export async function releaseOrderOfPayment(
  tx: Tx,
  paymentId: string,
  to: 'CANCELLED' | 'EXPIRED',
  reason: string,
  now = new Date(),
): Promise<boolean> {
  const order = await tx.order.findUnique({
    where: { paymentId },
    select: { id: true, branchId: true, items: true },
  });
  if (!order) return false;
  const moved = await tx.order.updateMany({
    where: { id: order.id, status: OrderStatus.PENDING_PAYMENT },
    data: {
      status: to,
      cancelReason: reason,
      cancelledAt: now,
      reservedUntil: null,
    },
  });
  if (moved.count === 0) return false;
  await giveBack(tx, order.branchId, order.items);
  return true;
}

export interface SettledOrder {
  orderId: string;
  /** Stock insuffisant pour une commande payée APRÈS l'expiration de sa réservation */
  oversold: boolean;
}

/**
 * Le paiement vient d'aboutir : la commande passe PAID, le code de retrait est posé, le stock
 * réservé est confirmé (reserved −= q ; quantity était déjà décompté). Si la réservation avait
 * déjà expiré (paiement tardif), on tente de reprendre le stock ; s'il manque, la commande reste
 * PAID (le fidèle a payé) et `oversold` est signalé pour le journal.
 */
export async function settleOrderPaid(
  tx: Tx,
  paymentId: string,
  now = new Date(),
): Promise<SettledOrder | null> {
  const order = await tx.order.findUnique({
    where: { paymentId },
    select: {
      id: true,
      organizationId: true,
      branchId: true,
      status: true,
      pickupCode: true,
      items: true,
    },
  });
  if (!order) return null;
  const wasPending = order.status === OrderStatus.PENDING_PAYMENT;
  const late =
    order.status === OrderStatus.EXPIRED ||
    order.status === OrderStatus.CANCELLED;
  if (!wasPending && !late) return null; // déjà payée, prête ou retirée

  let code = order.pickupCode;
  if (!code) {
    for (let i = 0; i < 5; i++) {
      const candidate = newPickupCode();
      const taken = await tx.order.findFirst({
        where: { organizationId: order.organizationId, pickupCode: candidate },
        select: { id: true },
      });
      if (!taken) {
        code = candidate;
        break;
      }
    }
  }
  const moved = await tx.order.updateMany({
    where: {
      id: order.id,
      status: wasPending
        ? OrderStatus.PENDING_PAYMENT
        : { in: [OrderStatus.EXPIRED, OrderStatus.CANCELLED] },
    },
    data: {
      status: OrderStatus.PAID,
      paidAt: now,
      pickupCode: code,
      reservedUntil: null,
      cancelledAt: null,
      cancelReason: null,
    },
  });
  if (moved.count === 0) return null;

  let oversold = false;
  for (const it of order.items) {
    if (wasPending) {
      await tx.productStock.updateMany({
        where: {
          variantId: it.variantId,
          branchId: order.branchId,
          reserved: { gte: it.quantity },
        },
        data: { reserved: { decrement: it.quantity } },
      });
    } else {
      const taken = await tx.productStock.updateMany({
        where: {
          variantId: it.variantId,
          branchId: order.branchId,
          quantity: { gte: it.quantity },
        },
        data: { quantity: { decrement: it.quantity } },
      });
      if (taken.count === 0) oversold = true;
    }
  }
  return { orderId: order.id, oversold };
}

/**
 * Libère les réservations dépassées (paiement jamais confirmé dans les temps) : commande EXPIRED,
 * stock rendu, paiement lié passé EXPIRED. Un paiement confirmé plus tard reprend la commande
 * (settleOrderPaid). Renvoie le nombre de commandes libérées.
 */
export async function releaseExpiredReservations(
  prisma: {
    order: Pick<Prisma.TransactionClient['order'], 'findMany'>;
    $transaction: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  },
  now = new Date(),
): Promise<number> {
  const due = await prisma.order.findMany({
    where: {
      status: OrderStatus.PENDING_PAYMENT,
      reservedUntil: { lt: now },
    },
    select: { id: true, paymentId: true },
    take: 200,
  });
  let released = 0;
  for (const o of due) {
    const ok = await prisma.$transaction(async (tx) => {
      const done = await releaseOrderOfPayment(
        tx,
        o.paymentId,
        'EXPIRED',
        'reservation_expired',
        now,
      );
      if (done) {
        await tx.payment.updateMany({
          where: {
            id: o.paymentId,
            status: { in: [PaymentStatus.INITIATED, PaymentStatus.PENDING] },
          },
          data: { status: PaymentStatus.EXPIRED, failureReason: 'expired' },
        });
      }
      return done;
    });
    if (ok) released++;
  }
  return released;
}

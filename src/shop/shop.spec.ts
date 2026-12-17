/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- matchers asymétriques de jest et mocks */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PaymentCallbackService } from '../payments/payment-callback.service';
import { returnPathFor } from '../payments/return-path';
import { ServiceFeeService } from '../payments/service-fee.service';
import { PaymentType } from '../generated/prisma/client';
import {
  releaseExpiredReservations,
  releaseOrderOfPayment,
  settleOrderPaid,
} from './order-settlement';
import { ShopAccessService } from './shop-access.service';
import { ShopAdminService } from './shop-admin.service';
import { ShopOrdersService } from './shop-orders.service';
import { ShopOrgOrdersService } from './shop-org-orders.service';
import {
  isValidPickupToken,
  newPickupCode,
  PICKUP_CHARS,
  pickupTokenOrderId,
  signPickupToken,
} from './shop-rules';

const D = (n: number) => new Prisma.Decimal(n);
const user = { id: 'u1', isSuperAdmin: false } as never;
const SECRET = 'test-secret-test-secret-test-secret';

// ───────────────────────── Création de commande ─────────────────────────

interface Setup {
  stock?: number;
  price?: number;
  status?: string;
  hiddenAt?: Date | null;
  verified?: boolean;
  maxPerOrder?: number | null;
  variantActive?: boolean;
  bearer?: 'PAYER' | 'ORGANIZATION';
  mode?: 'PAYER' | 'PLATFORM';
  checkoutFails?: boolean;
  takeCount?: number;
}

function orderSetup(o: Setup = {}) {
  const created: Record<string, Record<string, unknown>> = {};
  const country = {
    id: 'c1',
    isActive: true,
    currencyCode: 'XOF',
    currencySymbol: 'FCFA',
    currencyDecimals: 0,
    shopServiceFeeRate: D(7),
    seedServiceFeeRate: D(5),
    ticketServiceFeeRate: D(10),
    providerFeesPaidBy: o.mode ?? 'PLATFORM',
    providerFeeRate: D(3),
  };
  const tx = {
    productVariant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'v1',
        name: 'Relié',
        price: D(o.price ?? 5000),
        isActive: o.variantActive ?? true,
        product: {
          id: 'pr1',
          title: 'Mon livre',
          images: ['organizations/o1/shop/a.jpg'],
          status: o.status ?? 'PUBLISHED',
          hiddenAt: o.hiddenAt ?? null,
          maxPerOrder: o.maxPerOrder === undefined ? 3 : o.maxPerOrder,
          organization: {
            id: 'o1',
            name: 'Église',
            verificationStatus: o.verified === false ? 'PENDING' : 'VERIFIED',
            seedFeeBearer: 'PAYER',
            shopFeeBearer: o.bearer ?? 'PAYER',
            ticketFeeBearer: 'PAYER',
            country,
          },
        },
      }),
    },
    branch: {
      findFirst: jest.fn().mockResolvedValue({ id: 'b1', name: 'Branche' }),
    },
    productStock: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 's1', quantity: o.stock ?? 10, reserved: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: o.takeCount ?? 1 }),
    },
    payment: {
      create: jest.fn().mockImplementation(({ data }: { data: object }) => {
        created.payment = data as Record<string, unknown>;
        return Promise.resolve({
          id: 'p1',
          reference: 'ECL-AAAA-BBBB',
          ...data,
        });
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    order: {
      create: jest.fn().mockImplementation(({ data }: { data: object }) => {
        created.order = data as Record<string, unknown>;
        return Promise.resolve({ id: 'o-1', number: 'CMD-ABC234', ...data });
      }),
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ firstName: 'Awa', phone: '+2250700000000' }),
    },
    order: {
      ...tx.order,
      findFirst: jest.fn().mockResolvedValue({
        id: 'o-1',
        number: 'CMD-ABC234',
        status: 'PENDING_PAYMENT',
        pickupCode: null,
        items: [],
        organization: {
          id: 'o1',
          name: 'Église',
          slug: 'e',
          country: { currencySymbol: 'FCFA', currencyDecimals: 0 },
        },
        branch: { id: 'b1', name: 'Branche', city: null, address: null },
        payment: {
          status: 'PENDING',
          checkoutUrl: 'https://p.test/x',
          feeBearer: 'PAYER',
          providerFeesPaidBy: 'PLATFORM',
        },
        buyer: { id: 'u1' },
        subtotal: D(1),
        serviceFee: D(0),
        total: D(1),
        currencyCode: 'XOF',
      }),
    },
  };
  const fineopay = {
    isConfigured: () => true,
    createCheckout: o.checkoutFails
      ? jest.fn().mockRejectedValue(new Error('down'))
      : jest.fn().mockResolvedValue({
          paymentUrl: 'https://p.test/x',
          providerReference: 'L1',
        }),
  };
  const config = {
    get: (k: string) =>
      ({ PUBLIC_WEB_URL: 'https://w.test', PUBLIC_API_URL: 'https://a.test' })[
        k
      ],
    getOrThrow: () => SECRET,
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const svc = new ShopOrdersService(
    prisma as never,
    fineopay as never,
    audit as never,
    new ServiceFeeService(prisma as never),
    config as never,
    {
      signedUrl: (k: string) => Promise.resolve(`https://s.test/${k}`),
    } as never,
  );
  return { svc, tx, prisma, fineopay, created, audit };
}

const dto = { variantId: 'v1', branchId: 'b1', quantity: 2 };

describe('création d’une commande', () => {
  it('réserve le stock (−q disponible, +q réservé) et crée commande, ligne et paiement PURCHASE', async () => {
    const { svc, tx, created, fineopay } = orderSetup();
    await svc.create(user, dto);
    expect(tx.productStock.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', quantity: { gte: 2 } },
      data: { quantity: { decrement: 2 }, reserved: { increment: 2 } },
    });
    expect(created.payment).toMatchObject({
      type: 'PURCHASE',
      status: 'INITIATED',
      amount: 10000,
      branchId: 'b1',
      payerId: 'u1',
    });
    expect(created.order).toMatchObject({
      subtotal: 10000,
      paymentId: 'p1',
      branchId: 'b1',
      organizationId: 'o1',
    });
    const item = (created.order.items as { create: object[] }).create[0];
    expect(item).toMatchObject({
      productTitle: 'Mon livre',
      variantName: 'Relié',
      unitPrice: 5000,
      quantity: 2,
      lineTotal: 10000,
    });
    // réservation de 30 minutes
    const until = (created.order.reservedUntil as Date).getTime() - Date.now();
    expect(until).toBeGreaterThan(29 * 60_000);
    expect(until).toBeLessThanOrEqual(30 * 60_000);
    // URL de retour dédiée boutique
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        returnUrl: 'https://w.test/boutique/retour/p1',
      }),
    );
  });

  it('transaction sérialisable', async () => {
    const { svc, prisma } = orderSetup();
    await svc.create(user, dto);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
    });
  });

  it('stock insuffisant : 409 et aucune réservation', async () => {
    const { svc, tx } = orderSetup({ stock: 1 });
    await expect(svc.create(user, dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.productStock.updateMany).not.toHaveBeenCalled();
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('décompte conditionnel perdu (concurrence) : 409', async () => {
    const { svc, tx } = orderSetup({ takeCount: 0 });
    await expect(svc.create(user, dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('conflit de sérialisation (P2034) : 409 lisible', async () => {
    const { svc, prisma } = orderSetup();
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('x', {
        code: 'P2034',
        clientVersion: '7',
      }),
    );
    await expect(svc.create(user, dto)).rejects.toThrow(
      'Beaucoup de commandes en même temps. Réessayez dans un instant.',
    );
  });

  it('maxPerOrder : refusé au-delà', async () => {
    const { svc } = orderSetup({ maxPerOrder: 1 });
    await expect(svc.create(user, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('quantité 0 refusée', async () => {
    const { svc } = orderSetup();
    await expect(svc.quote({ ...dto, quantity: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    ['brouillon', { status: 'DRAFT' }],
    ['archivé', { status: 'ARCHIVED' }],
    ['masqué par le Super Admin', { hiddenAt: new Date() }],
    ['variante désactivée', { variantActive: false }],
  ])('produit %s : refusé (404)', async (_label, o) => {
    const { svc, tx } = orderSetup(o);
    await expect(svc.create(user, dto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.productStock.updateMany).not.toHaveBeenCalled();
  });

  it('ministère non vérifié : refusé', async () => {
    const { svc } = orderSetup({ verified: false });
    await expect(svc.create(user, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('mode PLATFORM, le fidèle paie : FineoPay reçoit prix + FA, tout est figé sur le paiement', async () => {
    const { svc, created, fineopay } = orderSetup({
      mode: 'PLATFORM',
      bearer: 'PAYER',
    });
    await svc.create(user, dto);
    // 10 000 × 7 % = 700
    expect(created.payment).toMatchObject({
      amount: 10000,
      serviceFeeRate: 7,
      serviceFeeAmount: 700,
      feeBearer: 'PAYER',
      totalAmount: 10700,
      netAmount: 10000,
      providerFeesPaidBy: 'PLATFORM',
    });
    expect(created.order).toMatchObject({
      subtotal: 10000,
      serviceFee: 700,
      total: 10700,
    });
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10700 }),
    );
  });

  it('mode PLATFORM, le ministère paie : total = prix, net = prix − FA', async () => {
    const { svc, created } = orderSetup({
      mode: 'PLATFORM',
      bearer: 'ORGANIZATION',
    });
    await svc.create(user, dto);
    expect(created.payment).toMatchObject({
      serviceFeeAmount: 700,
      feeBearer: 'ORGANIZATION',
      totalAmount: 10000,
      netAmount: 9300,
    });
  });

  it('mode PAYER : aucun frais Eclesify, même si le ministère a choisi de payer', async () => {
    const { svc, created, fineopay } = orderSetup({
      mode: 'PAYER',
      bearer: 'ORGANIZATION',
    });
    await svc.create(user, dto);
    expect(created.payment).toMatchObject({
      serviceFeeAmount: 0,
      serviceFeeRate: 0,
      totalAmount: 10000,
      netAmount: 10000,
      providerFeesPaidBy: 'PAYER',
    });
    expect(fineopay.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 10000 }),
    );
  });

  it('devis : mêmes montants que la création', async () => {
    const { svc } = orderSetup({ mode: 'PLATFORM' });
    await expect(svc.quote(dto)).resolves.toMatchObject({
      unitPrice: 5000,
      subtotal: 10000,
      serviceFee: 700,
      total: 10700,
      currency: 'XOF',
    });
  });

  it('lien FineoPay impossible : paiement en échec, commande annulée, stock rendu, 502', async () => {
    const { svc, tx } = orderSetup({ checkoutFails: true });
    tx.order.findUnique.mockResolvedValue({
      id: 'o-1',
      branchId: 'b1',
      items: [{ variantId: 'v1', quantity: 2 }],
    });
    tx.order.updateMany.mockResolvedValue({ count: 1 });
    await expect(svc.create(user, dto)).rejects.toMatchObject({ status: 502 });
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o-1', status: 'PENDING_PAYMENT' },
        data: expect.objectContaining({
          status: 'CANCELLED',
          cancelReason: 'checkout_failed',
        }),
      }),
    );
    expect(tx.productStock.updateMany).toHaveBeenLastCalledWith({
      where: { variantId: 'v1', branchId: 'b1', reserved: { gte: 2 } },
      data: { quantity: { increment: 2 }, reserved: { decrement: 2 } },
    });
  });
});

// ───────────────────────── Règles de stock (succès, échec, expiration) ─────────────────────────

function stockTx(order: object | null, moved = 1) {
  return {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: moved }),
    },
    productStock: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
}
const ORDER = {
  id: 'o-1',
  organizationId: 'o1',
  branchId: 'b1',
  status: 'PENDING_PAYMENT',
  pickupCode: null,
  items: [{ variantId: 'v1', quantity: 2 }],
};

describe('succès du paiement : commande payée', () => {
  it('PAID, code de retrait posé, réservé −q (le disponible était déjà décompté)', async () => {
    const tx = stockTx(ORDER);
    const r = await settleOrderPaid(tx as never, 'p1');
    expect(r).toEqual({ orderId: 'o-1', oversold: false });
    const upd = tx.order.updateMany.mock.calls[0][0] as {
      where: object;
      data: { status: string; pickupCode: string };
    };
    expect(upd.where).toEqual({ id: 'o-1', status: 'PENDING_PAYMENT' });
    expect(upd.data.status).toBe('PAID');
    expect(upd.data.pickupCode).toMatch(new RegExp(`^[${PICKUP_CHARS}]{6}$`));
    expect(tx.productStock.updateMany).toHaveBeenCalledWith({
      where: { variantId: 'v1', branchId: 'b1', reserved: { gte: 2 } },
      data: { reserved: { decrement: 2 } },
    });
  });

  it('garde le code déjà posé et ne fait rien si la commande est déjà payée', async () => {
    const paid = stockTx({ ...ORDER, status: 'PAID', pickupCode: 'ABC234' });
    expect(await settleOrderPaid(paid as never, 'p1')).toBeNull();
    expect(paid.productStock.updateMany).not.toHaveBeenCalled();
    const kept = stockTx({ ...ORDER, pickupCode: 'ZZZ999' });
    await settleOrderPaid(kept as never, 'p1');
    expect(
      (
        kept.order.updateMany.mock.calls[0][0] as {
          data: { pickupCode: string };
        }
      ).data.pickupCode,
    ).toBe('ZZZ999');
  });

  it('transition perdue (deux notifications) : aucune écriture de stock', async () => {
    const tx = stockTx(ORDER, 0);
    expect(await settleOrderPaid(tx as never, 'p1')).toBeNull();
    expect(tx.productStock.updateMany).not.toHaveBeenCalled();
  });

  it('paiement tardif sur commande expirée : reprend le stock s’il reste, sinon signale la survente', async () => {
    const tx = stockTx({ ...ORDER, status: 'EXPIRED' });
    expect(await settleOrderPaid(tx as never, 'p1')).toEqual({
      orderId: 'o-1',
      oversold: false,
    });
    expect(tx.productStock.updateMany).toHaveBeenCalledWith({
      where: { variantId: 'v1', branchId: 'b1', quantity: { gte: 2 } },
      data: { quantity: { decrement: 2 } },
    });
    const empty = stockTx({ ...ORDER, status: 'EXPIRED' });
    empty.productStock.updateMany.mockResolvedValue({ count: 0 });
    expect(await settleOrderPaid(empty as never, 'p1')).toEqual({
      orderId: 'o-1',
      oversold: true,
    });
  });
});

describe('échec / expiration : stock rendu une seule fois', () => {
  it('rend le stock (quantity +q, réservé −q) quand la transition aboutit', async () => {
    const tx = stockTx(ORDER);
    expect(
      await releaseOrderOfPayment(tx as never, 'p1', 'EXPIRED', 'expired'),
    ).toBe(true);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o-1', status: 'PENDING_PAYMENT' },
        data: expect.objectContaining({ status: 'EXPIRED' }),
      }),
    );
    expect(tx.productStock.updateMany).toHaveBeenCalledWith({
      where: { variantId: 'v1', branchId: 'b1', reserved: { gte: 2 } },
      data: { quantity: { increment: 2 }, reserved: { decrement: 2 } },
    });
  });

  it('deuxième passage : la transition conditionnelle échoue, le stock n’est pas rendu deux fois', async () => {
    const tx = stockTx(ORDER, 0);
    expect(
      await releaseOrderOfPayment(tx as never, 'p1', 'EXPIRED', 'expired'),
    ).toBe(false);
    expect(tx.productStock.updateMany).not.toHaveBeenCalled();
  });

  it('paiement sans commande (semence) : rien', async () => {
    const tx = stockTx(null);
    expect(
      await releaseOrderOfPayment(tx as never, 'p1', 'CANCELLED', 'x'),
    ).toBe(false);
  });

  it('le job libère les réservations dépassées et expire le paiement lié', async () => {
    const tx = stockTx(ORDER);
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue([{ id: 'o-1', paymentId: 'p1' }]),
      },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const now = new Date();
    expect(await releaseExpiredReservations(prisma as never, now)).toBe(1);
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PENDING_PAYMENT', reservedUntil: { lt: now } },
      }),
    );
    expect(tx.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'EXPIRED', failureReason: 'expired' },
      }),
    );
    // relancé alors que la commande est déjà libérée : 0
    const again = stockTx(ORDER, 0);
    const prisma2 = {
      order: {
        findMany: jest.fn().mockResolvedValue([{ id: 'o-1', paymentId: 'p1' }]),
      },
      $transaction: jest.fn((cb: (t: typeof again) => unknown) => cb(again)),
    };
    expect(await releaseExpiredReservations(prisma2 as never)).toBe(0);
    expect(again.productStock.updateMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────── Callback FineoPay : succès, registre, preuve ─────────────────────────

describe('callback FineoPay pour un paiement boutique', () => {
  function succeedSetup() {
    const entries: { walletId: string; type: string; amount: number }[] = [];
    const orderTx = stockTx(ORDER);
    const full = {
      id: 'p1',
      reference: 'ECL-X',
      type: 'PURCHASE',
      status: 'SUCCEEDED',
      branchId: 'b1',
      currencyCode: 'XOF',
      amount: D(10000),
      totalAmount: D(10700),
      serviceFeeAmount: D(700),
      feeBearer: 'PAYER',
      commissionAmount: null,
      providerFeesPaidBy: 'PLATFORM',
    };
    const tx = {
      ...orderTx,
      payment: {
        findUnique: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(full),
      },
      wallet: {
        upsert: jest.fn().mockResolvedValue({ id: 'W-BRANCH' }),
        findFirst: jest.fn().mockResolvedValue({ id: 'W-PLATFORM' }),
        create: jest.fn(),
      },
      ledgerEntry: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: (typeof entries)[0] }) => {
            entries.push(data);
            return Promise.resolve(data);
          }),
      },
      auditLog: { create: jest.fn() },
    };
    const prisma = { $transaction: (fn: (t: unknown) => unknown) => fn(tx) };
    const svc = new PaymentCallbackService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { svc, tx, entries };
  }

  it('succès : commande PAID, réservé libéré et registre de la branche de retrait', async () => {
    const { svc, tx, entries } = succeedSetup();
    const out = await (
      svc as unknown as { succeed: (id: string, n: object) => Promise<unknown> }
    ).succeed('p1', { status: 'SUCCEEDED' });
    expect(out).toMatchObject({ changed: true });
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID' }),
      }),
    );
    expect(tx.productStock.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { reserved: { decrement: 2 } } }),
    );
    expect(entries.map((e) => [e.walletId, e.type, e.amount])).toEqual([
      ['W-BRANCH', 'PAYMENT_RECEIVED', 10000],
      ['W-PLATFORM', 'PLATFORM_COMMISSION', 700],
    ]);
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { branchId: 'b1' } }),
    );
  });

  // Preuve FineoPay : l'adresse de retour du lien payé doit contenir le chemin propre au type
  async function proof(type: string, redirectUrl: string) {
    const payment = {
      id: 'p1',
      reference: 'ECL-X',
      type,
      status: 'PENDING',
      amount: D(10000),
      totalAmount: D(10000),
      currencyCode: 'XOF',
    };
    const prisma = {
      payment: {
        findUnique: jest.fn().mockResolvedValue(payment),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      paymentWebhookEvent: {
        create: jest.fn().mockResolvedValue({ id: 'e1' }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const fineopay = {
      fetchStatus: jest.fn().mockResolvedValue({
        status: 'SUCCEEDED',
        direction: 'cashin',
        amount: 10000,
        redirectUrl,
      }),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new PaymentCallbackService(
      prisma as never,
      fineopay as never,
      audit as never,
      {} as never,
    );
    const succeed = jest
      .fn()
      .mockResolvedValue({ changed: true, status: 'SUCCEEDED' });
    (svc as unknown as { succeed: unknown }).succeed = succeed;
    (svc as unknown as { sendReceipt: unknown }).sendReceipt = jest.fn();
    const res = await svc.handle({
      syncRef: 'ECL-X',
      reference: 'TRX1',
      status: 'success',
      amount: 10000,
    });
    return { res, succeed };
  }

  it('boutique : accepte /boutique/retour/<id>', async () => {
    const { succeed } = await proof(
      'PURCHASE',
      'https://w.test/boutique/retour/p1',
    );
    expect(succeed).toHaveBeenCalled();
  });

  it('boutique : refuse un lien de semence (/semer/retour/<id>)', async () => {
    const { res, succeed } = await proof(
      'PURCHASE',
      'https://w.test/semer/retour/p1',
    );
    expect(succeed).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ignored: true });
  });

  it('semence : refuse un lien boutique, accepte /semer/retour/<id>', async () => {
    const bad = await proof('SEED', 'https://w.test/boutique/retour/p1');
    expect(bad.succeed).not.toHaveBeenCalled();
    const good = await proof('SEED', 'https://w.test/semer/retour/p1');
    expect(good.succeed).toHaveBeenCalled();
  });

  it('boutique : refuse le lien d’un AUTRE paiement', async () => {
    const { succeed } = await proof(
      'PURCHASE',
      'https://w.test/boutique/retour/p2',
    );
    expect(succeed).not.toHaveBeenCalled();
  });

  it('chemin de retour par type', () => {
    expect(returnPathFor(PaymentType.PURCHASE, 'x')).toBe('/boutique/retour/x');
    expect(returnPathFor(PaymentType.SEED, 'x')).toBe('/semer/retour/x');
    expect(returnPathFor(PaymentType.TICKET, 'x')).toBe('/semer/retour/x');
  });
});

// ───────────────────────── Ministère : prête, retrait, droits ─────────────────────────

function orgSetup(
  o: { allowed?: string[]; order?: object | null; moved?: number } = {},
) {
  const row = {
    id: 'o-1',
    number: 'CMD-ABC234',
    status: 'PAID',
    branchId: 'b1',
    pickupCode: 'ABC234',
    items: [],
    organization: {
      id: 'o1',
      name: 'Église',
      slug: 'e',
      country: { currencySymbol: 'FCFA', currencyDecimals: 0 },
    },
    branch: { id: 'b1', name: 'Branche', city: null, address: null },
    payment: {
      status: 'SUCCEEDED',
      feeBearer: 'PAYER',
      providerFeesPaidBy: 'PLATFORM',
    },
    buyer: { id: 'u9', firstName: 'Awa', lastName: 'K', phone: '+225' },
    subtotal: D(1),
    serviceFee: D(0),
    total: D(1),
    currencyCode: 'XOF',
    ...(o.order ?? {}),
  };
  const prisma = {
    order: {
      findFirst: jest.fn().mockResolvedValue(o.order === null ? null : row),
      updateMany: jest.fn().mockResolvedValue({ count: o.moved ?? 1 }),
    },
  };
  const access = {
    orderBranchIds: jest.fn().mockResolvedValue(o.allowed ?? ['b1']),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const notifier = { orderReady: jest.fn().mockResolvedValue(undefined) };
  const svc = new ShopOrgOrdersService(
    prisma as never,
    access as never,
    audit as never,
    notifier as never,
    { getOrThrow: () => SECRET } as never,
    { signedUrl: (k: string) => Promise.resolve(k) } as never,
  );
  return { svc, prisma, audit, notifier, access };
}

describe('commandes côté ministère', () => {
  it('PAID → READY une seule fois, journalisé, l’acheteur est prévenu', async () => {
    const { svc, prisma, audit, notifier } = orgSetup();
    await svc.markReady(user, 'o1', 'o-1');
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-1', status: 'PAID' },
      data: expect.objectContaining({ status: 'READY' }),
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.order.ready' }),
    );
    expect(notifier.orderReady).toHaveBeenCalledWith('o-1');
  });

  it('READY une 2e fois : 409', async () => {
    const { svc, notifier } = orgSetup({ moved: 0 });
    await expect(svc.markReady(user, 'o1', 'o-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(notifier.orderReady).not.toHaveBeenCalled();
  });

  it('commande d’une branche hors droits : introuvable', async () => {
    const { svc } = orgSetup({ allowed: ['autre'] });
    await expect(svc.get(user, 'o1', 'o-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('la vue du ministère ne montre jamais le code de retrait', async () => {
    const { svc } = orgSetup();
    const v = await svc.get(user, 'o1', 'o-1');
    expect(v.pickupCode).toBeNull();
    expect(v.pickupToken).toBeNull();
    expect(v.buyer).toMatchObject({ firstName: 'Awa' });
  });

  it('retrait par code : PICKED_UP, renvoie commande et acheteur', async () => {
    const { svc, prisma, audit } = orgSetup();
    const out = await svc.pickup(user, 'o1', { code: ' abc-234 ' });
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'o1', pickupCode: 'ABC234' },
      }),
    );
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-1', status: { in: ['PAID', 'READY'] } },
      data: expect.objectContaining({
        status: 'PICKED_UP',
        pickedUpById: 'u1',
      }),
    });
    expect(out.buyer).toMatchObject({ id: 'u9' });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.order.picked_up' }),
    );
  });

  it('retrait par code : déjà retirée (statut ou transition perdue) → 409', async () => {
    const done = orgSetup({ order: { status: 'PICKED_UP' } });
    await expect(
      done.svc.pickup(user, 'o1', { code: 'ABC234' }),
    ).rejects.toThrow('Cette commande a déjà été retirée.');
    const race = orgSetup({ moved: 0 });
    await expect(
      race.svc.pickup(user, 'o1', { code: 'ABC234' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('mauvais code : 404', async () => {
    const { svc, prisma } = orgSetup({ order: null });
    await expect(
      svc.pickup(user, 'o1', { code: 'ZZZZZZ' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('mauvaise branche : 403 et rien n’est modifié', async () => {
    const { svc, prisma } = orgSetup({ allowed: ['autre-branche'] });
    await expect(
      svc.pickup(user, 'o1', { code: 'ABC234' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('retrait par jeton signé (QR) ; jeton falsifié refusé', async () => {
    const good = orgSetup();
    const token = signPickupToken(SECRET, 'o-1', 'ABC234');
    await expect(good.svc.pickup(user, 'o1', { token })).resolves.toBeDefined();
    const bad = orgSetup();
    await expect(
      bad.svc.pickup(user, 'o1', {
        token: signPickupToken('autre-secret-autre-secret-xx', 'o-1', 'ABC234'),
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(bad.prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('code ET jeton, ou aucun : 400', async () => {
    const { svc } = orgSetup();
    await expect(svc.pickup(user, 'o1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      svc.pickup(user, 'o1', { code: 'A', token: 'B' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('jeton de retrait', () => {
  it('signé, lié au code, vérifié à temps constant', () => {
    const t = signPickupToken(SECRET, 'o-1', 'ABC234');
    expect(pickupTokenOrderId(t)).toBe('o-1');
    expect(isValidPickupToken(SECRET, t, 'o-1', 'ABC234')).toBe(true);
    expect(isValidPickupToken(SECRET, t, 'o-1', 'ZZZ999')).toBe(false);
    expect(isValidPickupToken(SECRET, t, 'o-2', 'ABC234')).toBe(false);
    expect(pickupTokenOrderId('sans-point')).toBeNull();
  });

  it('code de retrait : 6 caractères sans ambiguïté', () => {
    for (let i = 0; i < 200; i++) {
      expect(newPickupCode()).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });
});

// ───────────────────────── Droits ─────────────────────────

describe('droits de la boutique', () => {
  function access(o: {
    orgAdmin?: boolean;
    roles?: string[];
    branchesAll?: string[];
  }) {
    const prisma = {
      branchRole: {
        count: jest.fn().mockResolvedValue(o.orgAdmin ? 1 : 0),
        findMany: jest
          .fn()
          .mockResolvedValue((o.roles ?? []).map((branchId) => ({ branchId }))),
      },
      branch: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            (o.branchesAll ?? ['b1', 'b2']).map((id) => ({ id })),
          ),
      },
    };
    const acc = {
      descendantIds: jest.fn((ids: string[]) =>
        Promise.resolve([...ids, `${ids[0]}-fille`]),
      ),
      assertOrgRole: jest.fn().mockResolvedValue([]),
    };
    const orgSeeds = { branchIds: jest.fn() };
    return {
      svc: new ShopAccessService(
        prisma as never,
        acc as never,
        orgSeeds as never,
      ),
      orgSeeds,
      acc,
    };
  }

  it('stock : ORG_ADMIN = toutes les branches, BRANCH_ADMIN = ses branches et leurs descendantes', async () => {
    await expect(
      access({ orgAdmin: true }).svc.stockBranchIds(user, 'o1'),
    ).resolves.toEqual(['b1', 'b2']);
    await expect(
      access({ roles: ['b2'] }).svc.stockBranchIds(user, 'o1'),
    ).resolves.toEqual(['b2', 'b2-fille']);
  });

  it('stock : sans rôle ORG_ADMIN/BRANCH_ADMIN (ex : trésorier) → 403', async () => {
    await expect(
      access({}).svc.stockBranchIds(user, 'o1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('catalogue : écriture réservée à ORG_ADMIN ; lecture refusée sans rôle', async () => {
    const a = access({});
    await a.svc.assertCatalogAdmin(user, 'o1');
    expect(a.acc.assertOrgRole).toHaveBeenCalledWith('u1', 'o1', ['ORG_ADMIN']);
    await expect(a.svc.assertCatalogReader(user, 'o1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('commandes : réutilise branchIds() des semences et traduit le refus en message boutique', async () => {
    const a = access({});
    a.orgSeeds.branchIds.mockResolvedValue(['b1']);
    await expect(a.svc.orderBranchIds(user, 'o1')).resolves.toEqual(['b1']);
    a.orgSeeds.branchIds.mockRejectedValue(new ForbiddenException('x'));
    await expect(a.svc.orderBranchIds(user, 'o1')).rejects.toThrow(
      'Vous n’avez pas les droits sur les commandes de cette église.',
    );
  });
});

// ───────────────────────── Super Admin ─────────────────────────

describe('masquage par le Super Admin', () => {
  function admin(moved: number, exists = 1) {
    const prisma = {
      product: {
        updateMany: jest.fn().mockResolvedValue({ count: moved }),
        count: jest.fn().mockResolvedValue(exists),
      },
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new ShopAdminService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
    );
    return { svc, prisma, audit };
  }
  const sa = { id: 'sa1', isSuperAdmin: true } as never;

  it('masque avec motif, par transition conditionnelle, et journalise', async () => {
    const { svc, prisma, audit } = admin(1);
    await expect(
      svc.hide(sa, 'pr1', { reason: 'Contenu inapproprié' }),
    ).resolves.toEqual({
      id: 'pr1',
      isHidden: true,
    });
    expect(prisma.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'pr1', hiddenAt: null },
      data: expect.objectContaining({
        hiddenReason: 'Contenu inapproprié',
        hiddenById: 'sa1',
      }),
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.product.hide' }),
    );
  });

  it('déjà masqué : 409 ; inconnu : 404', async () => {
    await expect(
      admin(0).svc.hide(sa, 'pr1', { reason: 'xxx' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      admin(0, 0).svc.hide(sa, 'pr1', { reason: 'xxx' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('ré-affiche (efface le motif) et journalise', async () => {
    const { svc, prisma, audit } = admin(1);
    await svc.show(sa, 'pr1');
    expect(prisma.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'pr1', hiddenAt: { not: null } },
      data: { hiddenAt: null, hiddenReason: null, hiddenById: null },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.product.show' }),
    );
  });
});

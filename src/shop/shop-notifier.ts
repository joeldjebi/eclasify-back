import { Injectable, Logger } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { BranchRoleType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotifyService } from '../push/push-notify.service';

/** Qui prépare les commandes d'une branche (comme les droits de la boutique). */
const STAFF_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
  BranchRoleType.TREASURER,
];

/** Notifications push de la boutique (acheteur, équipe de la branche de retrait). */
@Injectable()
export class ShopNotifier {
  private readonly logger = new Logger('ShopNotifier');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly push: PushNotifyService,
  ) {}

  /** Après un paiement boutique : succès → acheteur + équipe ; échec → rien (l'app affiche l'état). */
  async afterPayment(paymentId: string, succeeded: boolean): Promise<void> {
    if (!succeeded) return;
    try {
      const order = await this.prisma.order.findUnique({
        where: { paymentId },
        select: {
          id: true,
          number: true,
          buyerId: true,
          branchId: true,
          pickupCode: true,
          organization: { select: { name: true } },
        },
      });
      if (!order) return;
      const route = `eclesify://app/shop/orders/${order.id}`;
      await this.push.notifyUsers([order.buyerId], {
        title: 'Commande payée',
        body: `Code de retrait : ${order.pickupCode ?? ''} · ${order.organization.name} (${order.number})`,
        titleEn: 'Order paid',
        bodyEn: `Pickup code: ${order.pickupCode ?? ''} · ${order.organization.name} (${order.number})`,
        route,
        dataType: 'order',
      });
      const staff = await this.staffOf(order.branchId);
      await this.push.notifyUsers(
        staff.filter((id) => id !== order.buyerId),
        {
          title: 'Nouvelle commande à préparer',
          body: `Commande ${order.number} payée : à préparer pour le retrait.`,
          titleEn: 'New order to prepare',
          bodyEn: `Order ${order.number} is paid: prepare it for pickup.`,
          route: `eclesify://app/shop/manage/orders/${order.id}`,
          dataType: 'order',
        },
      );
    } catch (error) {
      this.logger.warn(
        `Notification de commande non envoyée : ${String(error)}`,
      );
    }
  }

  /** « Prête au retrait » → acheteur. */
  async orderReady(orderId: string): Promise<void> {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          number: true,
          buyerId: true,
          organization: { select: { name: true } },
          branch: { select: { name: true } },
        },
      });
      if (!order) return;
      await this.push.notifyUsers([order.buyerId], {
        title: 'Commande prête au retrait',
        body: `${order.number} vous attend à ${order.organization.name} (${order.branch.name}).`,
        titleEn: 'Order ready for pickup',
        bodyEn: `${order.number} is waiting for you at ${order.organization.name} (${order.branch.name}).`,
        route: `eclesify://app/shop/orders/${order.id}`,
        dataType: 'order',
      });
    } catch (error) {
      this.logger.warn(`Notification « prête » non envoyée : ${String(error)}`);
    }
  }

  /** Équipe d'une branche : rôles sur la branche ou ses ancêtres (l'ORG_ADMIN tient l'église mère). */
  private async staffOf(branchId: string): Promise<string[]> {
    const chain = await this.access.ancestorIds(branchId);
    const roles = await this.prisma.branchRole.findMany({
      where: { branchId: { in: chain }, role: { in: STAFF_ROLES } },
      select: { userId: true },
    });
    return [...new Set(roles.map((r) => r.userId))];
  }
}

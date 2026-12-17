import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { paginate } from '../common/dto/pagination-query.dto';
import { searchWords } from '../common/dto/sort-query';
import { Env } from '../config/env.validation';
import { OrderStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { OrgOrderListQueryDto, PickupDto } from './dto/shop.dto';
import { ShopAccessService } from './shop-access.service';
import { ShopNotifier } from './shop-notifier';
import { ORDER_INCLUDE, num, presentOrder } from './shop-presenter';
import {
  isValidPickupToken,
  normalizePickupCode,
  pickupTokenOrderId,
} from './shop-rules';

const INVALID_CODE =
  'Aucune commande ne correspond à ce retrait. Vérifiez le code ou scannez à nouveau.';
/** Commandes payées : ce que le ministère traite (les autres statuts se filtrent à la demande). */
const PAID_PIPELINE: OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
];

/** Commandes côté ministère : liste, préparation, retrait au comptoir, statistiques. */
@Injectable()
export class ShopOrgOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ShopAccessService,
    private readonly audit: AuditService,
    private readonly notifier: ShopNotifier,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: StorageService,
  ) {}

  private get deps() {
    return {
      storage: this.storage,
      secret: this.config.getOrThrow('JWT_ACCESS_SECRET', { infer: true }),
    };
  }

  /** Filtre commun : branches autorisées, statut, branche, période, recherche. */
  static where(
    allowedBranchIds: string[] | null,
    organizationId: string | undefined,
    query: OrgOrderListQueryDto,
  ): Prisma.OrderWhereInput {
    const words = searchWords(query.q);
    return {
      ...(organizationId ? { organizationId } : {}),
      ...(allowedBranchIds ? { branchId: { in: allowedBranchIds } } : {}),
      status: query.status ?? { in: PAID_PIPELINE },
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lt: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(words.length
        ? {
            AND: words.map((w) => ({
              OR: [
                { number: { contains: w, mode: 'insensitive' as const } },
                {
                  buyer: {
                    firstName: { contains: w, mode: 'insensitive' as const },
                  },
                },
                {
                  buyer: {
                    lastName: { contains: w, mode: 'insensitive' as const },
                  },
                },
                { buyer: { phone: { contains: w } } },
              ],
            })),
          }
        : {}),
    };
  }

  static orderBy(
    query: OrgOrderListQueryDto,
  ): Prisma.OrderOrderByWithRelationInput[] {
    const dir = query.order ?? 'desc';
    return [{ [query.sort ?? 'createdAt']: dir }, { id: 'desc' }];
  }

  async list(
    user: AuthUser,
    organizationId: string,
    query: OrgOrderListQueryDto,
  ) {
    const allowed = await this.access.orderBranchIds(user, organizationId);
    if (query.branchId && !allowed.includes(query.branchId)) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur les commandes de cette branche.',
      );
    }
    const where = ShopOrgOrdersService.where(
      query.branchId ? [query.branchId] : allowed,
      organizationId,
      query,
    );
    const [total, rows] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: ORDER_INCLUDE,
        orderBy: ShopOrgOrdersService.orderBy(query),
        ...paginate(query),
      }),
    ]);
    return {
      items: await Promise.all(
        rows.map((r) => presentOrder(r, this.deps, 'staff')),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  private async owned(user: AuthUser, organizationId: string, id: string) {
    const allowed = await this.access.orderBranchIds(user, organizationId);
    const row = await this.prisma.order.findFirst({
      where: { id, organizationId },
      include: ORDER_INCLUDE,
    });
    if (!row || !allowed.includes(row.branchId)) {
      throw new NotFoundException('Cette commande est introuvable.');
    }
    return row;
  }

  async get(user: AuthUser, organizationId: string, id: string) {
    return presentOrder(
      await this.owned(user, organizationId, id),
      this.deps,
      'staff',
    );
  }

  /** PAID → READY (« Prête au retrait »), une seule fois ; prévient l'acheteur. */
  async markReady(user: AuthUser, organizationId: string, id: string) {
    const order = await this.owned(user, organizationId, id);
    const moved = await this.prisma.order.updateMany({
      where: { id: order.id, status: OrderStatus.PAID },
      data: { status: OrderStatus.READY, readyAt: new Date() },
    });
    if (moved.count === 0) {
      throw new ConflictException(
        'Cette commande n’est pas à préparer (elle est déjà prête, retirée ou non payée).',
      );
    }
    await this.audit.log({
      actorId: user.id,
      action: 'shop.order.ready',
      entityType: 'Order',
      entityId: order.id,
      data: { organizationId, number: order.number, branchId: order.branchId },
    });
    void this.notifier.orderReady(order.id);
    return this.get(user, organizationId, id);
  }

  /**
   * Retrait au comptoir par code (saisi) ou jeton signé (QR) : PAID/READY → PICKED_UP, une seule
   * fois (updateMany conditionnel). Renvoie la commande et l'acheteur pour l'affichage.
   */
  async pickup(user: AuthUser, organizationId: string, dto: PickupDto) {
    if (!!dto.code === !!dto.token) {
      throw new BadRequestException(
        'Saisissez le code de retrait ou scannez le QR.',
      );
    }
    const allowed = await this.access.orderBranchIds(user, organizationId);
    let found: {
      id: string;
      branchId: string;
      status: OrderStatus;
      pickupCode: string | null;
    } | null;
    if (dto.token) {
      const orderId = pickupTokenOrderId(dto.token);
      found = orderId
        ? await this.prisma.order.findFirst({
            where: { id: orderId, organizationId },
            select: {
              id: true,
              branchId: true,
              status: true,
              pickupCode: true,
            },
          })
        : null;
      const secret = this.config.getOrThrow('JWT_ACCESS_SECRET', {
        infer: true,
      });
      if (
        !found ||
        !found.pickupCode ||
        !isValidPickupToken(secret, dto.token, found.id, found.pickupCode)
      ) {
        throw new NotFoundException(INVALID_CODE);
      }
    } else {
      found = await this.prisma.order.findFirst({
        where: { organizationId, pickupCode: normalizePickupCode(dto.code!) },
        select: { id: true, branchId: true, status: true, pickupCode: true },
      });
      if (!found) throw new NotFoundException(INVALID_CODE);
    }
    if (!allowed.includes(found.branchId)) {
      throw new ForbiddenException(
        'Cette commande se retire dans une autre branche.',
      );
    }
    if (found.status === OrderStatus.PICKED_UP) {
      throw new ConflictException('Cette commande a déjà été retirée.');
    }
    const moved = await this.prisma.order.updateMany({
      where: {
        id: found.id,
        status: { in: [OrderStatus.PAID, OrderStatus.READY] },
      },
      data: {
        status: OrderStatus.PICKED_UP,
        pickedUpAt: new Date(),
        pickedUpById: user.id,
      },
    });
    if (moved.count === 0) {
      throw new ConflictException('Cette commande a déjà été retirée.');
    }
    await this.audit.log({
      actorId: user.id,
      action: 'shop.order.picked_up',
      entityType: 'Order',
      entityId: found.id,
      data: {
        organizationId,
        branchId: found.branchId,
        method: dto.token ? 'qr' : 'code',
      },
    });
    const order = await this.get(user, organizationId, found.id);
    return { order, buyer: order.buyer };
  }

  /** Chiffres du tableau de bord : à préparer, prêtes, CA et commandes payées du mois. */
  async stats(user: AuthUser, organizationId: string) {
    const allowed = await this.access.orderBranchIds(user, organizationId);
    const base = { organizationId, branchId: { in: allowed } };
    const now = new Date();
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const [toPrepare, ready, month, pickedUp, org] = await Promise.all([
      this.prisma.order.count({ where: { ...base, status: OrderStatus.PAID } }),
      this.prisma.order.count({
        where: { ...base, status: OrderStatus.READY },
      }),
      this.prisma.order.aggregate({
        where: {
          ...base,
          status: { in: PAID_PIPELINE },
          paidAt: { gte: monthStart },
        },
        _count: true,
        _sum: { subtotal: true },
      }),
      this.prisma.order.count({
        where: {
          ...base,
          status: OrderStatus.PICKED_UP,
          pickedUpAt: { gte: monthStart },
        },
      }),
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: {
          country: { select: { currencyCode: true, currencySymbol: true } },
        },
      }),
    ]);
    return {
      toPrepare,
      ready,
      monthRevenue: num(month._sum.subtotal),
      monthOrders: month._count,
      monthPickedUp: pickedUp,
      monthStart,
      currencyCode: org?.country.currencyCode ?? null,
      currencySymbol: org?.country.currencySymbol ?? null,
    };
  }
}

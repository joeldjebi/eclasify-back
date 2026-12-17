import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { paginate } from '../common/dto/pagination-query.dto';
import { Env } from '../config/env.validation';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  AdminOrderListQueryDto,
  AdminProductListQueryDto,
  HideProductDto,
} from './dto/shop.dto';
import { ShopOrgOrdersService } from './shop-org-orders.service';
import {
  mainImageUrl,
  num,
  ORDER_INCLUDE,
  presentOrder,
} from './shop-presenter';

/** Super Admin : modération des produits (masquer / ré-afficher) et vue de toutes les commandes. */
@Injectable()
export class ShopAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: StorageService,
  ) {}

  async listProducts(query: AdminProductListQueryDto) {
    const where: Prisma.ProductWhereInput = {
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.hidden === true ? { hiddenAt: { not: null } } : {}),
      ...(query.hidden === false ? { hiddenAt: null } : {}),
      ...(query.q
        ? {
            OR: [
              {
                title: {
                  contains: query.q.trim(),
                  mode: 'insensitive' as const,
                },
              },
              {
                organization: {
                  name: {
                    contains: query.q.trim(),
                    mode: 'insensitive' as const,
                  },
                },
              },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paginate(query),
        include: {
          organization: { select: { id: true, name: true, slug: true } },
          variants: { select: { price: true, isActive: true } },
          hiddenBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
    ]);
    const items = await Promise.all(
      rows.map(async (p) => {
        const prices = p.variants
          .filter((v) => v.isActive)
          .map((v) => num(v.price));
        return {
          id: p.id,
          title: p.title,
          category: p.category,
          status: p.status,
          image: await mainImageUrl(this.storage, p.images),
          organization: p.organization,
          priceMin: prices.length ? Math.min(...prices) : null,
          isHidden: p.hiddenAt !== null,
          hiddenAt: p.hiddenAt,
          hiddenReason: p.hiddenReason,
          hiddenBy: p.hiddenBy,
          createdAt: p.createdAt,
        };
      }),
    );
    return { items, total, page: query.page, limit: query.limit };
  }

  /** Masque un produit (motif obligatoire) : il disparaît de la boutique, les commandes en cours continuent. */
  async hide(user: AuthUser, id: string, dto: HideProductDto) {
    const moved = await this.prisma.product.updateMany({
      where: { id, hiddenAt: null },
      data: {
        hiddenAt: new Date(),
        hiddenReason: dto.reason,
        hiddenById: user.id,
      },
    });
    if (moved.count === 0)
      await this.missingOr('Ce produit est déjà masqué.', id);
    await this.audit.log({
      actorId: user.id,
      action: 'shop.product.hide',
      entityType: 'Product',
      entityId: id,
      data: { reason: dto.reason },
    });
    return { id, isHidden: true };
  }

  async show(user: AuthUser, id: string) {
    const moved = await this.prisma.product.updateMany({
      where: { id, hiddenAt: { not: null } },
      data: { hiddenAt: null, hiddenReason: null, hiddenById: null },
    });
    if (moved.count === 0)
      await this.missingOr('Ce produit n’est pas masqué.', id);
    await this.audit.log({
      actorId: user.id,
      action: 'shop.product.show',
      entityType: 'Product',
      entityId: id,
    });
    return { id, isHidden: false };
  }

  private async missingOr(conflict: string, id: string): Promise<never> {
    const exists = await this.prisma.product.count({ where: { id } });
    if (!exists) throw new NotFoundException('Ce produit est introuvable.');
    throw new ConflictException(conflict);
  }

  /** Commandes de tous les ministères (mêmes filtres que la vue du ministère, plus `organizationId`). */
  async listOrders(query: AdminOrderListQueryDto) {
    const where = ShopOrgOrdersService.where(
      query.branchId ? [query.branchId] : null,
      query.organizationId,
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
    const deps = {
      storage: this.storage,
      secret: this.config.getOrThrow('JWT_ACCESS_SECRET', { infer: true }),
    };
    return {
      items: await Promise.all(rows.map((r) => presentOrder(r, deps, 'staff'))),
      total,
      page: query.page,
      limit: query.limit,
    };
  }
}

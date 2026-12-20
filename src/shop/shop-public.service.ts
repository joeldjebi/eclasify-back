import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import {
  OrganizationKind,
  Prisma,
  ProductStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { ProductListQueryDto } from './dto/shop.dto';
import { imageUrls, mainImageUrl, num } from './shop-presenter';
import { DISPLAY_STOCK_CAP } from './shop-rules';

/** Un produit est visible des fidèles : publié, non masqué, ministère vérifié, pays actif. */
export const VISIBLE_PRODUCT: Prisma.ProductWhereInput = {
  status: ProductStatus.PUBLISHED,
  hiddenAt: null,
  organization: {
    verificationStatus: VerificationStatus.VERIFIED,
    kind: OrganizationKind.CHURCH,
    country: { isActive: true },
  },
};

const CARD_INCLUDE = {
  organization: {
    select: {
      id: true,
      name: true,
      slug: true,
      country: {
        select: {
          currencyCode: true,
          currencySymbol: true,
          currencyDecimals: true,
        },
      },
    },
  },
  variants: {
    where: { isActive: true },
    orderBy: { position: 'asc' },
    include: {
      stocks: {
        where: { quantity: { gt: 0 }, branch: { isActive: true } },
        include: {
          branch: {
            select: { id: true, name: true, city: true, address: true },
          },
        },
      },
    },
  },
} satisfies Prisma.ProductInclude;

type CardRow = Prisma.ProductGetPayload<{ include: typeof CARD_INCLUDE }>;

/** Boutique publique (sans connexion) : listes, détail, produits liés à un message ou une série. */
@Injectable()
export class ShopPublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private async card(p: CardRow) {
    const prices = p.variants.map((v) => num(v.price));
    return {
      id: p.id,
      title: p.title,
      category: p.category,
      image: await mainImageUrl(this.storage, p.images),
      priceMin: prices.length ? Math.min(...prices) : null,
      priceMax: prices.length ? Math.max(...prices) : null,
      available: p.variants.some((v) => v.stocks.length > 0),
      currencyCode: p.organization.country.currencyCode,
      currencySymbol: p.organization.country.currencySymbol,
      currencyDecimals: p.organization.country.currencyDecimals,
      organization: {
        id: p.organization.id,
        name: p.organization.name,
        slug: p.organization.slug,
      },
    };
  }

  /** Produits d'un ministère (par slug). */
  async listByOrganization(slug: string, query: ProductListQueryDto) {
    const org = await this.prisma.organization.findFirst({
      where: {
        slug,
        verificationStatus: VerificationStatus.VERIFIED,
        kind: OrganizationKind.CHURCH,
        country: { isActive: true },
      },
      select: { id: true },
    });
    if (!org) throw new NotFoundException('Cette église est introuvable.');
    const where: Prisma.ProductWhereInput = {
      ...VISIBLE_PRODUCT,
      organizationId: org.id,
      ...(query.category ? { category: query.category } : {}),
      ...(query.q
        ? { title: { contains: query.q.trim(), mode: 'insensitive' } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: CARD_INCLUDE,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        ...paginate(query),
      }),
    ]);
    return {
      items: await Promise.all(rows.map((r) => this.card(r))),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** Détail : variantes et prix, branches de retrait ayant du stock (quantité plafonnée à l'affichage). */
  async detail(id: string) {
    const p = await this.prisma.product.findFirst({
      where: { id, ...VISIBLE_PRODUCT },
      include: {
        ...CARD_INCLUDE,
        teachings: {
          include: { teaching: { select: { id: true, title: true } } },
        },
        series: { include: { series: { select: { id: true, title: true } } } },
      },
    });
    if (!p) throw new NotFoundException('Ce produit n’est plus disponible.');
    const cap = (q: number) =>
      Math.min(q, p.maxPerOrder ?? DISPLAY_STOCK_CAP, DISPLAY_STOCK_CAP);
    const branches = new Map<
      string,
      {
        id: string;
        name: string;
        city: string | null;
        address: string | null;
        stock: { variantId: string; available: number }[];
      }
    >();
    for (const v of p.variants) {
      for (const s of v.stocks) {
        const b = branches.get(s.branchId) ?? { ...s.branch, stock: [] };
        b.stock.push({ variantId: v.id, available: cap(s.quantity) });
        branches.set(s.branchId, b);
      }
    }
    return {
      ...(await this.card(p)),
      description: p.description,
      images: await imageUrls(this.storage, p.images),
      maxPerOrder: p.maxPerOrder,
      variants: p.variants.map((v) => ({
        id: v.id,
        name: v.name,
        price: num(v.price),
        available: v.stocks.length > 0,
      })),
      branches: [...branches.values()],
      teachings: p.teachings.map((t) => t.teaching),
      series: p.series.map((s) => s.series),
    };
  }

  private async cards(where: Prisma.ProductWhereInput) {
    const rows = await this.prisma.product.findMany({
      where: { ...VISIBLE_PRODUCT, ...where },
      include: CARD_INCLUDE,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    return { items: await Promise.all(rows.map((r) => this.card(r))) };
  }

  /** « Le livre de ce message » : produits liés à l'enseignement. */
  async forTeaching(teachingId: string) {
    return this.cards({ teachings: { some: { teachingId } } });
  }

  /** « Le livre de cette série » : produits liés à la série. */
  async forSeries(seriesId: string) {
    return this.cards({ series: { some: { seriesId } } });
  }
}

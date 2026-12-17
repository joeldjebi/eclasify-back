import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { ExternalImageService } from '../common/external-image/external-image.service';
import { isExternalImageRef } from '../common/external-image/external-image';
import { AuditService } from '../common/audit/audit.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { paginate } from '../common/dto/pagination-query.dto';
import { MediaKind, Prisma, ProductStatus } from '../generated/prisma/client';
import { matchesMagicBytes, MEDIA_RULES } from '../media/media-rules';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  AdjustStockDto,
  CreateProductDto,
  ProductListQueryDto,
  SetStockDto,
  UpdateProductDto,
  UpdateVariantDto,
  VariantInputDto,
} from './dto/shop.dto';
import { ShopAccessService } from './shop-access.service';
import { imageUrls, mainImageUrl, num } from './shop-presenter';
import { decimalsOf, MAX_IMAGES, productImagePrefix } from './shop-rules';

const PRODUCT_INCLUDE = {
  variants: { orderBy: { position: 'asc' } },
  teachings: { include: { teaching: { select: { id: true, title: true } } } },
  series: { include: { series: { select: { id: true, title: true } } } },
} satisfies Prisma.ProductInclude;

async function readHead(path: string): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(16);
    await handle.read(buf, 0, 16, 0);
    return buf;
  } finally {
    await handle.close();
  }
}

/** Catalogue et stock de la boutique, côté ministère. */
@Injectable()
export class ShopCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ShopAccessService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly externalImages: ExternalImageService,
  ) {}

  // ── Utilitaires ──

  private async currency(organizationId: string) {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        country: {
          select: {
            currencyCode: true,
            currencySymbol: true,
            currencyDecimals: true,
          },
        },
      },
    });
    if (!org) throw new NotFoundException('Cette église est introuvable.');
    return org.country;
  }

  private assertPrice(price: number, decimals: number) {
    if (decimalsOf(price) > decimals) {
      throw new BadRequestException(
        decimals === 0
          ? 'Le prix doit être un nombre entier dans la devise de votre pays.'
          : `Le prix ne peut pas avoir plus de ${decimals} décimales.`,
      );
    }
  }

  /**
   * Photos : clés de stockage de cette boutique ou liens https:// (mélange possible).
   * Renvoie la liste nettoyée dans le même ordre. Les liens déjà présents sur le produit
   * ne sont pas revérifiés.
   */
  private async assertImages(
    organizationId: string,
    images: string[],
    existing: string[] = [],
  ): Promise<string[]> {
    const prefix = productImagePrefix(organizationId);
    const cleaned = images.map((i) => (isExternalImageRef(i) ? i.trim() : i));
    if (
      cleaned.length < 1 ||
      cleaned.length > MAX_IMAGES ||
      new Set(cleaned).size !== cleaned.length ||
      cleaned.some(
        (k) =>
          !isExternalImageRef(k) && (!k.startsWith(prefix) || k.includes('..')),
      )
    ) {
      throw new BadRequestException(
        'Ajoutez de 1 à 6 photos (envoyées depuis votre boutique ou par lien https://).',
      );
    }
    await Promise.all(
      cleaned
        .filter((i) => isExternalImageRef(i) && !existing.includes(i))
        .map((i) => this.externalImages.assertUsable(i)),
    );
    return cleaned;
  }

  /** Enseignements et séries liés : du même ministère. */
  private async assertLinks(
    organizationId: string,
    teachingIds: string[] = [],
    seriesIds: string[] = [],
  ) {
    const [teachings, series] = await Promise.all([
      teachingIds.length
        ? this.prisma.teaching.count({
            where: {
              id: { in: teachingIds },
              branch: { organizationId },
            },
          })
        : 0,
      seriesIds.length
        ? this.prisma.series.count({
            where: { id: { in: seriesIds }, branch: { organizationId } },
          })
        : 0,
    ]);
    if (
      teachings !== new Set(teachingIds).size ||
      series !== new Set(seriesIds).size
    ) {
      throw new BadRequestException(
        'Les messages et séries liés doivent appartenir à votre ministère.',
      );
    }
  }

  private async owned(organizationId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, organizationId },
      include: PRODUCT_INCLUDE,
    });
    if (!product) throw new NotFoundException('Ce produit est introuvable.');
    return product;
  }

  private async present(
    product: Prisma.ProductGetPayload<{ include: typeof PRODUCT_INCLUDE }>,
    currency: { currencyCode: string; currencySymbol: string },
  ) {
    const {
      teachings,
      series,
      hiddenById: _h,
      createdById: _c,
      ...rest
    } = product;
    void _h;
    void _c;
    return {
      ...rest,
      images: await imageUrls(this.storage, product.images),
      imageKeys: product.images,
      isHidden: product.hiddenAt !== null,
      variants: product.variants.map((v) => ({ ...v, price: num(v.price) })),
      teachings: teachings.map((t) => t.teaching),
      series: series.map((s) => s.series),
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
    };
  }

  // ── Images ──

  /** Envoie une photo de produit (JPEG, PNG, WebP, 5 Mo max) dans le stockage du ministère. */
  async uploadImage(
    user: AuthUser,
    organizationId: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    try {
      await this.access.assertCatalogAdmin(user, organizationId);
      const rules = MEDIA_RULES[MediaKind.IMAGE];
      if (!rules.mimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          `Format non accepté pour IMAGE : ${file.mimetype}.`,
        );
      }
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException(
          `Fichier trop lourd : ${Math.round(rules.maxBytes / 1024 / 1024)} Mo maximum.`,
        );
      }
      if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }
      const ext = extname(file.originalname)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '');
      const key = `${productImagePrefix(organizationId)}${randomUUID()}${ext}`;
      await this.storage.put(key, file.path, file.mimetype);
      return { key, url: await this.storage.signedUrl(key) };
    } finally {
      await rm(file.path, { force: true });
    }
  }

  // ── Produits ──

  async list(
    user: AuthUser,
    organizationId: string,
    query: ProductListQueryDto,
  ) {
    await this.access.assertCatalogReader(user, organizationId);
    const branchIds = await this.access.stockBranchIds(user, organizationId);
    const currency = await this.currency(organizationId);
    const where: Prisma.ProductWhereInput = {
      organizationId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.q
        ? { title: { contains: query.q.trim(), mode: 'insensitive' } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paginate(query),
        include: {
          variants: {
            orderBy: { position: 'asc' },
            include: {
              stocks: {
                where: { branchId: { in: branchIds } },
                select: { quantity: true, reserved: true },
              },
            },
          },
        },
      }),
    ]);
    const items = await Promise.all(
      rows.map(async (p) => ({
        id: p.id,
        title: p.title,
        category: p.category,
        status: p.status,
        isHidden: p.hiddenAt !== null,
        hiddenReason: p.hiddenReason,
        image: await mainImageUrl(this.storage, p.images),
        maxPerOrder: p.maxPerOrder,
        priceMin: p.variants.length
          ? Math.min(...p.variants.map((v) => num(v.price)))
          : null,
        variantCount: p.variants.length,
        // Stock des branches que l'utilisateur gère
        available: p.variants.reduce(
          (n, v) => n + v.stocks.reduce((m, s) => m + s.quantity, 0),
          0,
        ),
        reserved: p.variants.reduce(
          (n, v) => n + v.stocks.reduce((m, s) => m + s.reserved, 0),
          0,
        ),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        currencyCode: currency.currencyCode,
        currencySymbol: currency.currencySymbol,
      })),
    );
    return { items, total, page: query.page, limit: query.limit };
  }

  async get(user: AuthUser, organizationId: string, productId: string) {
    await this.access.assertCatalogReader(user, organizationId);
    const product = await this.owned(organizationId, productId);
    return this.present(product, await this.currency(organizationId));
  }

  async create(user: AuthUser, organizationId: string, dto: CreateProductDto) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const currency = await this.currency(organizationId);
    dto.variants.forEach((v) =>
      this.assertPrice(v.price, currency.currencyDecimals),
    );
    const images = await this.assertImages(organizationId, dto.images);
    await this.assertLinks(organizationId, dto.teachingIds, dto.seriesIds);
    const product = await this.prisma.product.create({
      data: {
        organizationId,
        createdById: user.id,
        title: dto.title,
        description: dto.description || null,
        category: dto.category,
        images,
        maxPerOrder: dto.maxPerOrder ?? null,
        status: ProductStatus.DRAFT,
        variants: {
          create: dto.variants.map((v, i) => ({
            name: v.name,
            price: v.price,
            position: i,
          })),
        },
        teachings: {
          create: [...new Set(dto.teachingIds ?? [])].map((teachingId) => ({
            teachingId,
          })),
        },
        series: {
          create: [...new Set(dto.seriesIds ?? [])].map((seriesId) => ({
            seriesId,
          })),
        },
      },
      include: PRODUCT_INCLUDE,
    });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.product.create',
      entityType: 'Product',
      entityId: product.id,
      data: { organizationId, title: product.title },
    });
    return this.present(product, currency);
  }

  async update(
    user: AuthUser,
    organizationId: string,
    productId: string,
    dto: UpdateProductDto,
  ) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const current = await this.owned(organizationId, productId);
    const images = dto.images
      ? await this.assertImages(organizationId, dto.images, current.images)
      : undefined;
    if (dto.teachingIds || dto.seriesIds) {
      await this.assertLinks(organizationId, dto.teachingIds, dto.seriesIds);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id: productId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description || null }
            : {}),
          ...(dto.category ? { category: dto.category } : {}),
          ...(images ? { images } : {}),
          ...(dto.maxPerOrder !== undefined
            ? { maxPerOrder: dto.maxPerOrder }
            : {}),
        },
      });
      if (dto.teachingIds) {
        await tx.productTeaching.deleteMany({ where: { productId } });
        await tx.productTeaching.createMany({
          data: [...new Set(dto.teachingIds)].map((teachingId) => ({
            productId,
            teachingId,
          })),
        });
      }
      if (dto.seriesIds) {
        await tx.productSeries.deleteMany({ where: { productId } });
        await tx.productSeries.createMany({
          data: [...new Set(dto.seriesIds)].map((seriesId) => ({
            productId,
            seriesId,
          })),
        });
      }
    });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.product.update',
      entityType: 'Product',
      entityId: productId,
      data: { organizationId, fields: Object.keys(dto) },
    });
    return this.get(user, organizationId, productId);
  }

  /** Publication directe (DRAFT/ARCHIVED → PUBLISHED) : au moins une photo et une variante active. */
  async publish(user: AuthUser, organizationId: string, productId: string) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const product = await this.owned(organizationId, productId);
    if (
      product.images.length === 0 ||
      !product.variants.some((v) => v.isActive)
    ) {
      throw new BadRequestException(
        'Pour publier, ajoutez au moins une photo et une variante active.',
      );
    }
    return this.setStatus(
      user,
      organizationId,
      productId,
      ProductStatus.PUBLISHED,
      'shop.product.publish',
    );
  }

  /** Retire de la vente en gardant le produit en brouillon. */
  unpublish(user: AuthUser, organizationId: string, productId: string) {
    return this.setStatus(
      user,
      organizationId,
      productId,
      ProductStatus.DRAFT,
      'shop.product.unpublish',
    );
  }

  archive(user: AuthUser, organizationId: string, productId: string) {
    return this.setStatus(
      user,
      organizationId,
      productId,
      ProductStatus.ARCHIVED,
      'shop.product.archive',
    );
  }

  private async setStatus(
    user: AuthUser,
    organizationId: string,
    productId: string,
    status: ProductStatus,
    action: string,
  ) {
    await this.access.assertCatalogAdmin(user, organizationId);
    await this.owned(organizationId, productId);
    await this.prisma.product.update({
      where: { id: productId },
      data: {
        status,
        ...(status === ProductStatus.PUBLISHED
          ? { publishedAt: new Date() }
          : {}),
      },
    });
    await this.audit.log({
      actorId: user.id,
      action,
      entityType: 'Product',
      entityId: productId,
      data: { organizationId, status },
    });
    return this.get(user, organizationId, productId);
  }

  /** Suppression possible tant que le produit n'a jamais été commandé (sinon : archiver). */
  async remove(user: AuthUser, organizationId: string, productId: string) {
    await this.access.assertCatalogAdmin(user, organizationId);
    await this.owned(organizationId, productId);
    const ordered = await this.prisma.orderItem.count({
      where: { variant: { productId } },
    });
    if (ordered > 0) {
      throw new ConflictException(
        'Ce produit a déjà été commandé : archivez-le plutôt que de le supprimer.',
      );
    }
    await this.prisma.product.delete({ where: { id: productId } });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.product.delete',
      entityType: 'Product',
      entityId: productId,
      data: { organizationId },
    });
  }

  // ── Variantes ──

  async addVariant(
    user: AuthUser,
    organizationId: string,
    productId: string,
    dto: VariantInputDto,
  ) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const product = await this.owned(organizationId, productId);
    const currency = await this.currency(organizationId);
    this.assertPrice(dto.price, currency.currencyDecimals);
    if (product.variants.length >= 30) {
      throw new BadRequestException(
        'Un produit ne peut pas avoir plus de 30 variantes.',
      );
    }
    const variant = await this.prisma.productVariant.create({
      data: {
        productId,
        name: dto.name,
        price: dto.price,
        position: product.variants.length
          ? Math.max(...product.variants.map((v) => v.position)) + 1
          : 0,
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.variant.create',
      entityType: 'ProductVariant',
      entityId: variant.id,
      data: { organizationId, productId, price: dto.price },
    });
    return this.get(user, organizationId, productId);
  }

  async updateVariant(
    user: AuthUser,
    organizationId: string,
    productId: string,
    variantId: string,
    dto: UpdateVariantDto,
  ) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const product = await this.owned(organizationId, productId);
    const variant = product.variants.find((v) => v.id === variantId);
    if (!variant)
      throw new NotFoundException('Cette variante est introuvable.');
    if (dto.price !== undefined) {
      const currency = await this.currency(organizationId);
      this.assertPrice(dto.price, currency.currencyDecimals);
    }
    if (
      dto.isActive === false &&
      product.status === ProductStatus.PUBLISHED &&
      !product.variants.some((v) => v.id !== variantId && v.isActive)
    ) {
      throw new BadRequestException(
        'Un produit publié doit garder au moins une variante active.',
      );
    }
    await this.prisma.productVariant.update({
      where: { id: variantId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.price !== undefined ? { price: dto.price } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.position !== undefined ? { position: dto.position } : {}),
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.variant.update',
      entityType: 'ProductVariant',
      entityId: variantId,
      data: { organizationId, productId, fields: Object.keys(dto) },
    });
    return this.get(user, organizationId, productId);
  }

  async removeVariant(
    user: AuthUser,
    organizationId: string,
    productId: string,
    variantId: string,
  ) {
    await this.access.assertCatalogAdmin(user, organizationId);
    const product = await this.owned(organizationId, productId);
    if (!product.variants.some((v) => v.id === variantId)) {
      throw new NotFoundException('Cette variante est introuvable.');
    }
    if (product.variants.length <= 1) {
      throw new BadRequestException(
        'Un produit doit avoir au moins une variante.',
      );
    }
    const ordered = await this.prisma.orderItem.count({ where: { variantId } });
    if (ordered > 0) {
      throw new ConflictException(
        'Cette variante a déjà été commandée : désactivez-la plutôt que de la supprimer.',
      );
    }
    await this.prisma.productVariant.delete({ where: { id: variantId } });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.variant.delete',
      entityType: 'ProductVariant',
      entityId: variantId,
      data: { organizationId, productId },
    });
    return this.get(user, organizationId, productId);
  }

  // ── Stock par branche ──

  /** Stock du produit : pour chaque variante, une ligne par branche gérée par l'utilisateur. */
  async stock(user: AuthUser, organizationId: string, productId: string) {
    const branchIds = await this.access.stockBranchIds(user, organizationId);
    const product = await this.owned(organizationId, productId);
    const [branches, stocks] = await Promise.all([
      this.prisma.branch.findMany({
        where: { id: { in: branchIds }, isActive: true },
        orderBy: [{ parentId: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, city: true },
      }),
      this.prisma.productStock.findMany({
        where: {
          variantId: { in: product.variants.map((v) => v.id) },
          branchId: { in: branchIds },
        },
      }),
    ]);
    return {
      productId,
      variants: product.variants.map((v) => ({
        id: v.id,
        name: v.name,
        isActive: v.isActive,
        branches: branches.map((b) => {
          const s = stocks.find(
            (x) => x.variantId === v.id && x.branchId === b.id,
          );
          return {
            branchId: b.id,
            branchName: b.name,
            city: b.city,
            quantity: s?.quantity ?? 0,
            reserved: s?.reserved ?? 0,
          };
        }),
      })),
    };
  }

  private async stockTarget(
    user: AuthUser,
    organizationId: string,
    productId: string,
    variantId: string,
    branchId: string,
  ) {
    const branchIds = await this.access.stockBranchIds(user, organizationId);
    if (!branchIds.includes(branchId)) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur le stock de cette branche.',
      );
    }
    const product = await this.owned(organizationId, productId);
    if (!product.variants.some((v) => v.id === variantId)) {
      throw new NotFoundException('Cette variante est introuvable.');
    }
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, organizationId, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Cette branche est introuvable.');
  }

  /** Règle la quantité disponible d'une variante dans une branche (valeur absolue). */
  async setStock(
    user: AuthUser,
    organizationId: string,
    productId: string,
    dto: SetStockDto,
  ) {
    await this.stockTarget(
      user,
      organizationId,
      productId,
      dto.variantId,
      dto.branchId,
    );
    const key = {
      variantId_branchId: { variantId: dto.variantId, branchId: dto.branchId },
    };
    const before = await this.prisma.productStock.findUnique({ where: key });
    await this.prisma.productStock.upsert({
      where: key,
      update: { quantity: dto.quantity },
      create: {
        variantId: dto.variantId,
        branchId: dto.branchId,
        quantity: dto.quantity,
      },
    });
    await this.audit.log({
      actorId: user.id,
      action: 'shop.stock.set',
      entityType: 'ProductStock',
      entityId: dto.variantId,
      data: {
        organizationId,
        productId,
        branchId: dto.branchId,
        before: before?.quantity ?? 0,
        after: dto.quantity,
      },
    });
    return this.stock(user, organizationId, productId);
  }

  /** Ajoute ou retire une quantité ; le disponible ne peut pas devenir négatif. */
  async adjustStock(
    user: AuthUser,
    organizationId: string,
    productId: string,
    dto: AdjustStockDto,
  ) {
    await this.stockTarget(
      user,
      organizationId,
      productId,
      dto.variantId,
      dto.branchId,
    );
    if (dto.delta === 0) {
      throw new BadRequestException('L’ajustement ne peut pas être nul.');
    }
    const key = {
      variantId_branchId: { variantId: dto.variantId, branchId: dto.branchId },
    };
    await this.prisma.productStock.upsert({
      where: key,
      update: {},
      create: { variantId: dto.variantId, branchId: dto.branchId, quantity: 0 },
    });
    const moved = await this.prisma.productStock.updateMany({
      where: {
        variantId: dto.variantId,
        branchId: dto.branchId,
        ...(dto.delta < 0 ? { quantity: { gte: -dto.delta } } : {}),
      },
      data: { quantity: { increment: dto.delta } },
    });
    if (moved.count === 0) {
      throw new ConflictException(
        'Stock disponible insuffisant pour ce retrait.',
      );
    }
    await this.audit.log({
      actorId: user.id,
      action: 'shop.stock.adjust',
      entityType: 'ProductStock',
      entityId: dto.variantId,
      data: {
        organizationId,
        productId,
        branchId: dto.branchId,
        delta: dto.delta,
      },
    });
    return this.stock(user, organizationId, productId);
  }
}

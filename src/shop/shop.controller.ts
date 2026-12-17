import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import {
  AdjustStockDto,
  AdminOrderListQueryDto,
  AdminProductListQueryDto,
  CreateOrderDto,
  CreateProductDto,
  HideProductDto,
  MyOrdersQueryDto,
  OrgOrderListQueryDto,
  PickupDto,
  ProductListQueryDto,
  SetStockDto,
  ShopQuoteQueryDto,
  UpdateProductDto,
  UpdateVariantDto,
  VariantInputDto,
} from './dto/shop.dto';
import { ShopAdminService } from './shop-admin.service';
import { ShopCatalogService } from './shop-catalog.service';
import { ShopOrdersService } from './shop-orders.service';
import { ShopOrgOrdersService } from './shop-org-orders.service';
import { ShopPublicService } from './shop-public.service';

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Boutique publique : produits d'un ministère, détail, produits liés, devis (sans connexion). */
@ApiTags('Boutique')
@Controller('shop')
export class ShopPublicController {
  constructor(
    private readonly shop: ShopPublicService,
    private readonly orders: ShopOrdersService,
  ) {}

  @Public()
  @Get('organizations/:slug/products')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  list(@Param('slug') slug: string, @Query() query: ProductListQueryDto) {
    return this.shop.listByOrganization(slug, query);
  }

  @Public()
  @Get('products/:id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.shop.detail(id);
  }

  @Public()
  @Get('teachings/:id/products')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  forTeaching(@Param('id', ParseUUIDPipe) id: string) {
    return this.shop.forTeaching(id);
  }

  @Public()
  @Get('series/:id/products')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  forSeries(@Param('id', ParseUUIDPipe) id: string) {
    return this.shop.forSeries(id);
  }

  /** Devis : `?variantId&branchId&quantity` → prix, frais de service, total, devise. */
  @Public()
  @Get('quote')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  quote(@Query() query: ShopQuoteQueryDto) {
    return this.orders.quote(query);
  }
}

/** Fidèle : commander (paiement FineoPay), suivre une commande, « Mes achats ». */
@ApiTags('Boutique — fidèle')
@ApiBearerAuth()
@Controller()
export class ShopOrdersController {
  constructor(private readonly orders: ShopOrdersService) {}

  @Post('shop/orders')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOrderDto) {
    return this.orders.create(user, dto);
  }

  @Get('me/shop/orders')
  mine(@CurrentUser() user: AuthUser, @Query() query: MyOrdersQueryDto) {
    return this.orders.listMine(user, query);
  }

  /** État d'une commande (à interroger après le retour du paiement). */
  @Get('shop/orders/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(user, id);
  }
}

/** Ministère : catalogue, stock, commandes et retrait au comptoir. */
@ApiTags('Boutique — ministère')
@ApiBearerAuth()
@Controller('organizations/:orgId/shop')
export class OrgShopController {
  constructor(
    private readonly catalog: ShopCatalogService,
    private readonly orders: ShopOrgOrdersService,
  ) {}

  /** Envoie une photo de produit (multipart, champ `file`) → { key, url }. */
  @Post('images')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('file', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: IMAGE_MAX_BYTES, files: 1 },
    }),
  )
  uploadImage(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.catalog.uploadImage(user, orgId, file);
  }

  // ── Produits ──

  @Get('products')
  products(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: ProductListQueryDto,
  ) {
    return this.catalog.list(user, orgId, query);
  }

  @Post('products')
  createProduct(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: CreateProductDto,
  ) {
    return this.catalog.create(user, orgId, dto);
  }

  @Get('products/:id')
  product(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.get(user, orgId, id);
  }

  @Patch('products/:id')
  updateProduct(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.catalog.update(user, orgId, id, dto);
  }

  @Delete('products/:id')
  @HttpCode(204)
  async removeProduct(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.catalog.remove(user, orgId, id);
  }

  @Post('products/:id/publish')
  @HttpCode(200)
  publish(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.publish(user, orgId, id);
  }

  @Post('products/:id/unpublish')
  @HttpCode(200)
  unpublish(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.unpublish(user, orgId, id);
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.archive(user, orgId, id);
  }

  // ── Variantes ──

  @Post('products/:id/variants')
  addVariant(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VariantInputDto,
  ) {
    return this.catalog.addVariant(user, orgId, id, dto);
  }

  @Patch('products/:id/variants/:variantId')
  updateVariant(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateVariantDto,
  ) {
    return this.catalog.updateVariant(user, orgId, id, variantId, dto);
  }

  @Delete('products/:id/variants/:variantId')
  removeVariant(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
  ) {
    return this.catalog.removeVariant(user, orgId, id, variantId);
  }

  // ── Stock par branche ──

  @Get('products/:id/stock')
  stock(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.stock(user, orgId, id);
  }

  @Put('products/:id/stock')
  setStock(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetStockDto,
  ) {
    return this.catalog.setStock(user, orgId, id, dto);
  }

  @Post('products/:id/stock/adjust')
  @HttpCode(200)
  adjustStock(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdjustStockDto,
  ) {
    return this.catalog.adjustStock(user, orgId, id, dto);
  }

  // ── Commandes ──

  @Get('stats')
  stats(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.orders.stats(user, orgId);
  }

  @Get('orders')
  orderList(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: OrgOrderListQueryDto,
  ) {
    return this.orders.list(user, orgId, query);
  }

  /** Retrait au comptoir : `{ code }` saisi ou `{ token }` (QR) → { order, buyer }. */
  @Post('orders/pickup')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  pickup(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: PickupDto,
  ) {
    return this.orders.pickup(user, orgId, dto);
  }

  @Get('orders/:id')
  order(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.get(user, orgId, id);
  }

  @Post('orders/:id/ready')
  @HttpCode(200)
  ready(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.markReady(user, orgId, id);
  }
}

/** Super Admin : modération de la boutique. */
@ApiTags('Super Admin — Boutique')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/shop')
export class AdminShopController {
  constructor(private readonly admin: ShopAdminService) {}

  @Get('products')
  products(@Query() query: AdminProductListQueryDto) {
    return this.admin.listProducts(query);
  }

  @Post('products/:id/hide')
  @HttpCode(200)
  hide(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HideProductDto,
  ) {
    return this.admin.hide(user, id, dto);
  }

  @Post('products/:id/show')
  @HttpCode(200)
  show(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.show(user, id);
  }

  @Get('orders')
  orders(@Query() query: AdminOrderListQueryDto) {
    return this.admin.listOrders(query);
  }
}

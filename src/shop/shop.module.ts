import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { PaymentsModule } from '../payments/payments.module';
import { ShopAccessService } from './shop-access.service';
import { ShopAdminService } from './shop-admin.service';
import { ShopCatalogService } from './shop-catalog.service';
import { ShopOrdersService } from './shop-orders.service';
import { ShopOrgOrdersService } from './shop-org-orders.service';
import { ShopPublicService } from './shop-public.service';
import {
  AdminShopController,
  OrgShopController,
  ShopOrdersController,
  ShopPublicController,
} from './shop.controller';

/** Boutique : biens physiques vendus par les ministères, payés en Mobile Money, retirés à l'église. */
@Module({
  imports: [AccessModule, PaymentsModule],
  controllers: [
    ShopPublicController,
    ShopOrdersController,
    OrgShopController,
    AdminShopController,
  ],
  providers: [
    ShopAccessService,
    ShopPublicService,
    ShopOrdersService,
    ShopCatalogService,
    ShopOrgOrdersService,
    ShopAdminService,
  ],
})
export class ShopModule {}

import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { PushModule } from '../push/push.module';
import { ShopNotifier } from '../shop/shop-notifier';
import { FineoPayClient } from './fineopay.client';
import { OrgSeedsService } from './org-seeds.service';
import { PaymentCallbackService } from './payment-callback.service';
import { PaymentExpiryService } from './payment-expiry.service';
import {
  FineoPayCallbackController,
  OrgSeedsController,
  OrgWithdrawalsController,
  SeedsController,
} from './payments.controller';
import { ServiceFeeService } from './service-fee.service';
import { SeedsService } from './seeds.service';
import { WithdrawalsService } from './withdrawals.service';

/** Semences : paiement par FineoPay, callback, reçus, expiration et vue de l'église. */
@Module({
  imports: [AccessModule, PushModule],
  controllers: [
    SeedsController,
    OrgSeedsController,
    OrgWithdrawalsController,
    FineoPayCallbackController,
  ],
  providers: [
    FineoPayClient,
    SeedsService,
    ServiceFeeService,
    OrgSeedsService,
    WithdrawalsService,
    PaymentCallbackService,
    PaymentExpiryService,
    ShopNotifier,
  ],
  exports: [
    PaymentExpiryService,
    FineoPayClient,
    ServiceFeeService,
    OrgSeedsService,
    ShopNotifier,
  ],
})
export class PaymentsModule {}

import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { PushModule } from '../push/push.module';
import { ShopNotifier } from '../shop/shop-notifier';
import { FineoPayClient } from './fineopay.client';
import { OfferingNotifier } from './offering-notifier';
import { OrgSeedsService } from './org-seeds.service';
import { PaymentCallbackService } from './payment-callback.service';
import { PaymentExpiryService } from './payment-expiry.service';
import {
  FineoPayCallbackController,
  FineoPayPspWebhookController,
  OrgSeedsController,
  OrgWithdrawalsController,
  SeedsController,
} from './payments.controller';
import { FineoPayLinkProvider } from './providers/fineopay-link.provider';
import { FineoPayPspClient } from './providers/fineopay-psp.client';
import { FineoPayPspProvider } from './providers/fineopay-psp.provider';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { PspAdminController } from './providers/psp-admin.controller';
import { PspAdminService } from './providers/psp-admin.service';
import { PspWebhookService } from './providers/psp-webhook.service';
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
    FineoPayPspWebhookController,
    PspAdminController,
  ],
  providers: [
    FineoPayClient,
    FineoPayLinkProvider,
    FineoPayPspClient,
    FineoPayPspProvider,
    PaymentProviderRegistry,
    PspWebhookService,
    PspAdminService,
    SeedsService,
    ServiceFeeService,
    OrgSeedsService,
    WithdrawalsService,
    PaymentCallbackService,
    PaymentExpiryService,
    ShopNotifier,
    OfferingNotifier,
  ],
  exports: [
    PaymentExpiryService,
    FineoPayClient,
    PaymentProviderRegistry,
    PspAdminService,
    ServiceFeeService,
    OrgSeedsService,
    ShopNotifier,
    OfferingNotifier,
  ],
})
export class PaymentsModule {}

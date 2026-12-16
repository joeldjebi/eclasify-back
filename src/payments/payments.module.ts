import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { FineoPayClient } from './fineopay.client';
import { OrgSeedsService } from './org-seeds.service';
import { PaymentCallbackService } from './payment-callback.service';
import { PaymentExpiryService } from './payment-expiry.service';
import {
  FineoPayCallbackController,
  OrgSeedsController,
  SeedsController,
} from './payments.controller';
import { SeedsService } from './seeds.service';

/** Semences : paiement par FineoPay, callback, reçus, expiration et vue de l'église. */
@Module({
  imports: [AccessModule],
  controllers: [
    SeedsController,
    OrgSeedsController,
    FineoPayCallbackController,
  ],
  providers: [
    FineoPayClient,
    SeedsService,
    OrgSeedsService,
    PaymentCallbackService,
    PaymentExpiryService,
  ],
  exports: [PaymentExpiryService],
})
export class PaymentsModule {}

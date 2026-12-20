import { Module } from '@nestjs/common';
import { LivesModule } from '../lives/lives.module';
import { PaymentsModule } from '../payments/payments.module';
import { PushModule } from '../push/push.module';
import { TestimoniesModule } from '../testimonies/testimonies.module';
import { AdminIntercessorsService } from './intercession/admin-intercessors.service';
import {
  AdminIntercessorsController,
  IntercessionController,
  MyIntercessorController,
} from './intercession/intercession.controller';
import { IntercessionNotifier } from './intercession/intercession-notifier';
import { IntercessionReminderService } from './intercession/intercession-reminder.service';
import { IntercessionService } from './intercession/intercession.service';
import { IntercessorProfileService } from './intercession/intercessor-profile.service';
import {
  AdminPrayerController,
  MyPrayerRequestsController,
  PrayerInboxController,
  PrayerWallController,
} from './prayer.controller';
import { OfferingEligibilityService } from './offerings/offering-eligibility.service';
import { IntercessorKycService } from './offerings/intercessor-kyc.service';
import { IntercessorOfferingsService } from './offerings/intercessor-offerings.service';
import { IntercessorWalletService } from './offerings/intercessor-wallet.service';
import {
  AdminIntercessorKycController,
  MyIntercessorWalletController,
  MyOfferingsController,
} from './offerings/offerings.controller';
import { IntercessorPublicService } from './testimony/intercessor-public.service';
import {
  AdminPrayerTestimoniesController,
  MyPrayerTestimonyController,
  PrayerTestimonyReportController,
  PublicIntercessorsController,
} from './testimony/prayer-testimony.controller';
import { PrayerTestimonyAdminService } from './testimony/prayer-testimony-admin.service';
import { PrayerTestimonyService } from './testimony/prayer-testimony.service';
import { PrayerAccess } from './prayer-access';
import { PrayerAdminService } from './prayer-admin.service';
import { PrayerCrypto } from './prayer-crypto';
import { PrayerInboxService } from './prayer-inbox.service';
import { PrayerNotifier } from './prayer-notifier';
import { PrayerRequestsService } from './prayer-requests.service';
import { PrayerRetentionService } from './prayer-retention.service';
import { PrayerWallService } from './prayer-wall.service';

/** Demandes de prière privées (chiffrées) et mur de prière public. */
@Module({
  imports: [LivesModule, PushModule, PaymentsModule, TestimoniesModule],
  controllers: [
    MyPrayerRequestsController,
    PrayerInboxController,
    PrayerWallController,
    AdminPrayerController,
    MyIntercessorController,
    IntercessionController,
    AdminIntercessorsController,
    MyPrayerTestimonyController,
    PrayerTestimonyReportController,
    PublicIntercessorsController,
    AdminPrayerTestimoniesController,
    MyOfferingsController,
    MyIntercessorWalletController,
    AdminIntercessorKycController,
  ],
  providers: [
    PrayerAccess,
    PrayerCrypto,
    PrayerNotifier,
    PrayerRequestsService,
    PrayerInboxService,
    PrayerWallService,
    PrayerAdminService,
    PrayerRetentionService,
    IntercessorProfileService,
    IntercessionService,
    IntercessionNotifier,
    IntercessionReminderService,
    AdminIntercessorsService,
    PrayerTestimonyService,
    PrayerTestimonyAdminService,
    IntercessorPublicService,
    OfferingEligibilityService,
    IntercessorOfferingsService,
    IntercessorWalletService,
    IntercessorKycService,
  ],
  exports: [PrayerRetentionService, IntercessionReminderService, PrayerCrypto],
})
export class PrayerModule {}

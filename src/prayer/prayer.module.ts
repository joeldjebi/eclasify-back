import { Module } from '@nestjs/common';
import { LivesModule } from '../lives/lives.module';
import { PushModule } from '../push/push.module';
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
  imports: [LivesModule, PushModule],
  controllers: [
    MyPrayerRequestsController,
    PrayerInboxController,
    PrayerWallController,
    AdminPrayerController,
    MyIntercessorController,
    IntercessionController,
    AdminIntercessorsController,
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
  ],
  exports: [PrayerRetentionService, IntercessionReminderService],
})
export class PrayerModule {}

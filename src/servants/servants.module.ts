import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { PrayerModule } from '../prayer/prayer.module';
import { PushModule } from '../push/push.module';
import { AdminServantsService } from './admin-servants.service';
import { ServantChurchModule } from './servant-church.module';
import { MyServantContentController } from './servant-content.controller';
import { ServantContentService } from './servant-content.service';
import { ServantProfileService } from './servant-profile.service';
import { ServantPublicService } from './servant-public.service';
import { ServantTypesService } from './servant-types.service';
import {
  AdminServantsController,
  AdminServantTypesController,
  MyServantController,
  PublicServantsController,
} from './servants.controller';

/** Serviteurs de Dieu : profils solo (sans église), types, annuaire, validation par le Super Admin. */
@Module({
  imports: [ServantChurchModule, PrayerModule, PushModule, MediaModule],
  controllers: [
    MyServantController,
    MyServantContentController,
    PublicServantsController,
    AdminServantTypesController,
    AdminServantsController,
  ],
  providers: [
    ServantProfileService,
    ServantPublicService,
    ServantContentService,
    ServantTypesService,
    AdminServantsService,
  ],
})
export class ServantsModule {}

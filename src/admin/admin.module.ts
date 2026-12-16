import { Module } from '@nestjs/common';
import { HlsModule } from '../media/hls/hls.module';
import { MediaModule } from '../media/media.module';
import { TeachingsModule } from '../teachings/teachings.module';
import { AdminAuditLogsService } from './admin-audit-logs.service';
import { AdminOrganizationInsightsService } from './admin-organization-insights.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminTeachingsService } from './admin-teachings.service';
import { AdminUsersService } from './admin-users.service';
import {
  AdminAuditLogsController,
  AdminCommunicationsController,
  AdminFeaturedController,
  AdminOrganizationInsightsController,
  AdminStatsController,
  AdminTeachingsController,
  AdminUsersController,
  CatalogFeaturedController,
} from './admin.controller';
import { CommunicationsService } from './communications.service';
import { FeaturedService } from './featured.service';

/**
 * Console Super Admin : tableau de bord global, utilisateurs, prédications (modération),
 * mise en avant éditoriale, journal d'activité ; et l'accueil éditorial de l'app (/catalog/featured).
 */
@Module({
  imports: [TeachingsModule, MediaModule, HlsModule],
  controllers: [
    AdminStatsController,
    AdminUsersController,
    AdminTeachingsController,
    AdminFeaturedController,
    AdminAuditLogsController,
    AdminOrganizationInsightsController,
    AdminCommunicationsController,
    CatalogFeaturedController,
  ],
  providers: [
    AdminStatsService,
    AdminUsersService,
    AdminTeachingsService,
    FeaturedService,
    AdminAuditLogsService,
    AdminOrganizationInsightsService,
    CommunicationsService,
  ],
})
export class AdminModule {}

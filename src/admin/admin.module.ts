import { Module } from '@nestjs/common';
import { HlsModule } from '../media/hls/hls.module';
import { MediaModule } from '../media/media.module';
import { PushModule } from '../push/push.module';
import { TeachingsModule } from '../teachings/teachings.module';
import { AdminAuditLogsService } from './admin-audit-logs.service';
import { AdminOrganizationInsightsService } from './admin-organization-insights.service';
import { AdminFinanceReportService } from './admin-finance-report.service';
import { AdminTransactionsService } from './admin-transactions.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminTeachingsService } from './admin-teachings.service';
import { AdminUsersService } from './admin-users.service';
import { OfferingNotifier } from '../payments/offering-notifier';
import { AdminWithdrawalsService } from './admin-withdrawals.service';
import {
  AdminAuditLogsController,
  AdminCommunicationsController,
  AdminFinanceController,
  AdminTransactionsController,
  AdminFeaturedController,
  AdminOrganizationInsightsController,
  AdminPushController,
  AdminStatsController,
  AdminTeachingsController,
  AdminUsersController,
  AdminWithdrawalsController,
  CatalogFeaturedController,
} from './admin.controller';
import { CommunicationsService } from './communications.service';
import { PushCampaignsService } from './push-campaigns.service';
import { FeaturedService } from './featured.service';

/**
 * Console Super Admin : tableau de bord global, utilisateurs, prédications (modération),
 * mise en avant éditoriale, journal d'activité ; et l'accueil éditorial de l'app (/catalog/featured).
 */
@Module({
  imports: [PushModule, TeachingsModule, MediaModule, HlsModule],
  controllers: [
    AdminStatsController,
    AdminUsersController,
    AdminTeachingsController,
    AdminFeaturedController,
    AdminAuditLogsController,
    AdminOrganizationInsightsController,
    AdminCommunicationsController,
    AdminPushController,
    AdminWithdrawalsController,
    AdminTransactionsController,
    AdminFinanceController,
    CatalogFeaturedController,
  ],
  providers: [
    AdminStatsService,
    AdminUsersService,
    AdminTeachingsService,
    FeaturedService,
    AdminAuditLogsService,
    AdminOrganizationInsightsService,
    AdminWithdrawalsService,
    AdminTransactionsService,
    AdminFinanceReportService,
    CommunicationsService,
    PushCampaignsService,
    OfferingNotifier,
  ],
})
export class AdminModule {}

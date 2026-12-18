import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { SuperAdmin } from '../../common/decorators/super-admin.decorator';
import { PspAdminService } from './psp-admin.service';

/** Super Admin : FineoPay PSP (configuration, solde en lecture seule, webhook). Aucun transfert. */
@ApiTags('Super Admin — FineoPay PSP')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/payments/fineopay-psp')
export class PspAdminController {
  constructor(private readonly admin: PspAdminService) {}

  /** { configured, environment, webhookSecretConfigured, webhookUrl, channels, channelsSource } */
  @Get('status')
  status() {
    return this.admin.status();
  }

  /** Rapprochement : { enabled, configured, pspCountries, items:[{ currency, provider, ours, gap }], error } */
  @Get('balance')
  balance() {
    return this.admin.balance();
  }

  /** Enregistre l'adresse du webhook chez FineoPay (POST /webhooks), à la demande uniquement. */
  @Post('register-webhook')
  @HttpCode(200)
  registerWebhook(@CurrentUser() user: AuthUser) {
    return this.admin.registerWebhook(user.id);
  }
}

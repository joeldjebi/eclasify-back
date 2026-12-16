import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import {
  PushOpenedDto,
  PushPreferenceDto,
  RegisterDeviceDto,
} from './push.dto';
import { PushService } from './push.service';

/** Notifications push côté app mobile (voir docs/push-notifications.md). */
@ApiTags('Notifications push')
@ApiBearerAuth()
@Controller()
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Enregistre l'appareil (idempotent par jeton). À appeler à chaque lancement et à la connexion. */
  @Post('me/devices')
  @HttpCode(200)
  register(@CurrentUser() user: AuthUser, @Body() dto: RegisterDeviceDto) {
    return this.push.registerDevice(user.id, dto);
  }

  /** Retire l'appareil à la déconnexion. */
  @Delete('me/devices/:token')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('token') token: string) {
    await this.push.removeDevice(user.id, token);
  }

  /** Préférence « recevoir les notifications ». */
  @Get('me/push')
  preference(@CurrentUser() user: AuthUser) {
    return this.push.preference(user.id);
  }

  @Put('me/push')
  setPreference(@CurrentUser() user: AuthUser, @Body() dto: PushPreferenceDto) {
    return this.push.setPreference(user.id, dto.enabled);
  }

  /** L'app signale l'ouverture d'une notification (campaignId reçu dans `data`). */
  @Post('push/opened')
  @HttpCode(200)
  opened(@CurrentUser() user: AuthUser, @Body() dto: PushOpenedDto) {
    return this.push.recordOpen(user.id, dto.campaignId);
  }
}

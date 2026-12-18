import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Env } from '../config/env.validation';
import { isValidCallbackToken, presentedToken } from './callback-token';
import {
  CreateSeedDto,
  FeeQuoteQueryDto,
  MySeedListQueryDto,
  OrgSeedListQueryDto,
} from './dto/seeds.dto';
import {
  CreateWithdrawalDto,
  OrgSeedHistoryQueryDto,
  OrgWithdrawalListQueryDto,
} from './dto/withdrawals.dto';
import { OrgSeedsService } from './org-seeds.service';
import { WithdrawalsService } from './withdrawals.service';
import { PaymentCallbackService } from './payment-callback.service';
import { SeedsService } from './seeds.service';
import { PspWebhookService } from './providers/psp-webhook.service';
import { ServiceFeeService } from './service-fee.service';

/** Fidèle : semer (paiement FineoPay), suivre le statut, « Mes semences ». */
@ApiTags('Semences')
@ApiBearerAuth()
@Controller()
export class SeedsController {
  constructor(
    private readonly seeds: SeedsService,
    private readonly fees: ServiceFeeService,
  ) {}

  /**
   * Devis public (sans connexion) : `GET /seeds/quote?branchId=…&amount=…[&type=SEED|PURCHASE|TICKET]`
   * → { type, price, serviceFee, serviceFeeRate, total, net, feeBearer, providerFeesPaidByPayer, currency, currencySymbol,
   * currencyDecimals }. À afficher AVANT de payer.
   */
  @Public()
  @Get('seeds/quote')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  quote(@Query() query: FeeQuoteQueryDto) {
    return this.fees.quote(query);
  }

  /** Crée la semence et renvoie `paymentUrl` : la page de paiement FineoPay à ouvrir. */
  @Post('seeds')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSeedDto) {
    return this.seeds.create(user, dto);
  }

  @Get('me/seeds')
  mine(@CurrentUser() user: AuthUser, @Query() query: MySeedListQueryDto) {
    return this.seeds.listMine(user, query);
  }

  /** Statut d'une semence (à interroger après le retour du paiement). */
  @Get('seeds/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.seeds.get(user, id);
  }
}

/** Église : semences reçues et totaux. */
@ApiTags('Semences — église')
@ApiBearerAuth()
@Controller('organizations/:organizationId/seeds')
export class OrgSeedsController {
  constructor(private readonly orgSeeds: OrgSeedsService) {}

  @Get('summary')
  summary(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.orgSeeds.summary(user, organizationId);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrgSeedListQueryDto,
  ) {
    return this.orgSeeds.list(user, organizationId, query);
  }

  /** Historique paginé (page, limit, q, from, to, branchId, sort, order) avec total. */
  @Get('history')
  history(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrgSeedHistoryQueryDto,
  ) {
    return this.orgSeeds.history(user, organizationId, query);
  }
}

/** Église : soldes par branche et demandes de retrait (droits finance). */
@ApiTags('Retraits — église')
@ApiBearerAuth()
@Controller('organizations/:organizationId/withdrawals')
export class OrgWithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Get('balances')
  balances(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.withdrawals.balances(user, organizationId);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrgWithdrawalListQueryDto,
  ) {
    return this.withdrawals.list(user, organizationId, query);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() dto: CreateWithdrawalDto,
  ) {
    return this.withdrawals.create(user, organizationId, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.withdrawals.cancel(user, organizationId, id);
  }
}

/** Notification de FineoPay (sans session : authentifiée par FINEOPAY_CALLBACK_TOKEN). */
@ApiTags('Paiements')
@Controller('payments/fineopay')
export class FineoPayCallbackController {
  private readonly logger = new Logger('FineoPayCallback');

  constructor(
    private readonly callback: PaymentCallbackService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Public()
  @Post('callback')
  @HttpCode(200)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  handle(@Req() req: Request, @Body() body: unknown) {
    // FineoPay n'envoie ni jeton ni signature : la notification n'est qu'un signal, un succès est
    // revérifié auprès de FineoPay (PaymentCallbackService). Un jeton présenté doit être le bon.
    const expected = this.config.get('FINEOPAY_CALLBACK_TOKEN', {
      infer: true,
    });
    const presented = presentedToken(req.headers, req.query);
    if (presented && !isValidCallbackToken(expected, presented)) {
      this.logger.warn('Notification refusée : jeton invalide.');
      throw new UnauthorizedException('Notification non autorisée.');
    }
    return this.callback.handle(body);
  }
}

/** Webhook de FineoPay PSP (sans session : signature HMAC-SHA256, puis état revérifié chez FineoPay). */
@ApiTags('Paiements')
@Controller('payments/fineopay-psp')
export class FineoPayPspWebhookController {
  constructor(private readonly webhook: PspWebhookService) {}

  @Public()
  @Post('webhook')
  @HttpCode(200)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  handle(@Req() req: RawBodyRequest<Request>, @Body() body: unknown) {
    return this.webhook.handle({
      headers: req.headers,
      query: req.query,
      body,
      rawBody: req.rawBody?.toString('utf8'),
    });
  }
}

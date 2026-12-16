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
  MySeedListQueryDto,
  OrgSeedListQueryDto,
} from './dto/seeds.dto';
import { OrgSeedsService } from './org-seeds.service';
import { PaymentCallbackService } from './payment-callback.service';
import { SeedsService } from './seeds.service';

/** Fidèle : semer (paiement FineoPay), suivre le statut, « Mes semences ». */
@ApiTags('Semences')
@ApiBearerAuth()
@Controller()
export class SeedsController {
  constructor(private readonly seeds: SeedsService) {}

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

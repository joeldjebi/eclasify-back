import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthUser,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { SuperAdmin } from '../../common/decorators/super-admin.decorator';
import { AppLanguage } from '../../common/i18n/language';
import { Lang } from '../../common/i18n/request-language';
import { MEDIA_RULES } from '../../media/media-rules';
import {
  AdminKycQueryDto,
  CreateIntercessorWithdrawalDto,
  CreateOfferingDto,
  OfferingListQueryDto,
  OfferingQuoteQueryDto,
  ReviewKycDto,
  SubmitKycDto,
  WalletQueryDto,
  WithdrawalQuoteQueryDto,
} from './dto/offerings.dto';
import { IntercessorKycService } from './intercessor-kyc.service';
import { IntercessorOfferingsService } from './intercessor-offerings.service';
import { IntercessorWalletService } from './intercessor-wallet.service';

/** Fidèle : offrandes aux intercesseurs d'une demande exaucée et témoignée. */
@ApiTags('Intercesseurs — offrandes')
@ApiBearerAuth()
@Controller('me')
export class MyOfferingsController {
  constructor(private readonly offerings: IntercessorOfferingsService) {}

  /** Devis : montant, frais de service (fidèle), total. */
  @Get('prayer-requests/:id/offering-quote')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  quote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: OfferingQuoteQueryDto,
  ) {
    return this.offerings.quote(user, id, query);
  }

  /** Crée l'offrande et renvoie `paymentUrl` (ou `validationData` avec FineoPay PSP). */
  @Post('prayer-requests/:id/offerings')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateOfferingDto,
  ) {
    return this.offerings.create(user, id, dto);
  }

  @Get('offerings')
  list(@CurrentUser() user: AuthUser, @Query() query: OfferingListQueryDto) {
    return this.offerings.listMine(user, query);
  }

  /** Statut d'une offrande (page de retour du paiement). */
  @Get('offerings/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.offerings.get(user, id);
  }
}

/** Intercesseur : portefeuille, vérification d'identité et retraits. */
@ApiTags('Intercesseurs — portefeuille')
@ApiBearerAuth()
@Controller('me/intercessor')
export class MyIntercessorWalletController {
  constructor(
    private readonly wallet: IntercessorWalletService,
    private readonly kyc: IntercessorKycService,
  ) {}

  @Get('wallet')
  getWallet(
    @CurrentUser() user: AuthUser,
    @Query() query: WalletQueryDto,
    @Lang() lang: AppLanguage,
  ) {
    return this.wallet.wallet(user, query, lang);
  }

  @Get('kyc')
  getKyc(@CurrentUser() user: AuthUser) {
    return this.kyc.getMine(user);
  }

  /**
   * Vérification d'identité (multipart : `fullName`, `idType` facultatif, `idNumber`, fichier
   * `selfie` JPEG/PNG/WebP 5 Mo max). Le selfie reste privé.
   */
  @Post('kyc')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fullName', 'idNumber', 'selfie'],
      properties: {
        fullName: { type: 'string' },
        idType: { type: 'string' },
        idNumber: { type: 'string' },
        selfie: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('selfie', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MEDIA_RULES.IMAGE.maxBytes, files: 1 },
    }),
  )
  submitKyc(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitKycDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.kyc.submit(user, dto, file);
  }

  @Get('withdrawals/quote')
  quote(
    @CurrentUser() user: AuthUser,
    @Query() query: WithdrawalQuoteQueryDto,
  ) {
    return this.wallet.quote(user, query);
  }

  @Post('withdrawals')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createWithdrawal(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateIntercessorWithdrawalDto,
  ) {
    return this.wallet.createWithdrawal(user, dto);
  }

  /** Annule une demande tant qu'elle est en attente (le montant revient au solde). */
  @Delete('withdrawals/:id')
  cancelWithdrawal(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.wallet.cancelWithdrawal(user, id);
  }
}

/** Super Admin : vérifications d'identité des intercesseurs. */
@ApiTags('Super Admin — Vérification d’identité')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/intercessor-kyc')
export class AdminIntercessorKycController {
  constructor(private readonly kyc: IntercessorKycService) {}

  @Get()
  list(@Query() query: AdminKycQueryDto) {
    return this.kyc.adminList(query);
  }

  /** Numéro de pièce en clair et selfie (lien signé court) ; la lecture est auditée. */
  @Get(':id')
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.kyc.adminDetail(user.id, id);
  }

  @Patch(':id')
  review(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewKycDto,
  ) {
    return this.kyc.review(user.id, id, dto);
  }
}

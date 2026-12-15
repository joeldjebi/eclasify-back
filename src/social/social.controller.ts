import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Env } from '../config/env.validation';
import {
  CreateShareDto,
  LikesQueryDto,
  PreachersQueryDto,
  RankingsQueryDto,
  ResolveShareQueryDto,
  UpdatePreacherProfileDto,
} from './dto/social.dto';
import { FollowsService } from './follows.service';
import { LikesService } from './likes.service';
import { PreachersService } from './preachers.service';
import { RankingsService } from './rankings.service';
import { renderShareNotFound, renderSharePage } from './share-page';
import { PublicOrganizationQueryDto } from '../teachings/dto/teachings-query.dto';
import { SharesService } from './shares.service';

/** J'aime et abonnements du fidèle connecté (app mobile). */
@ApiTags('Mes J’aime et abonnements (app mobile)')
@ApiBearerAuth()
@Controller('me')
export class MySocialController {
  constructor(
    private readonly likes: LikesService,
    private readonly follows: FollowsService,
  ) {}

  /** Aimer un enseignement (idempotent) : renvoie `{ teachingId, likedByMe, likeCount }`. */
  @Put('likes/:teachingId')
  like(
    @CurrentUser() user: AuthUser,
    @Param('teachingId', ParseUUIDPipe) teachingId: string,
  ) {
    return this.likes.like(user.id, teachingId);
  }

  /** Ne plus aimer (idempotent). */
  @Delete('likes/:teachingId')
  unlike(
    @CurrentUser() user: AuthUser,
    @Param('teachingId', ParseUUIDPipe) teachingId: string,
  ) {
    return this.likes.unlike(user.id, teachingId);
  }

  /** Mes J'aime, du plus récent au plus ancien (présentation du catalogue + `likedAt`). */
  @Get('likes')
  listLikes(@CurrentUser() user: AuthUser, @Query() query: LikesQueryDto) {
    return this.likes.list(user.id, query);
  }

  /** Mes abonnements : `{ preachers, organizations }`, du plus récent au plus ancien. */
  @Get('follows')
  listFollows(@CurrentUser() user: AuthUser) {
    return this.follows.list(user.id);
  }

  /** Suivre un prédicateur : renvoie `{ preacherId, followedByMe, followerCount }`. */
  @Put('follows/preachers/:id')
  followPreacher(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.follows.followPreacher(user.id, id);
  }

  @Delete('follows/preachers/:id')
  unfollowPreacher(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.follows.unfollowPreacher(user.id, id);
  }

  /** Suivre un ministère : renvoie `{ organizationId, followedByMe, followerCount }`. */
  @Put('follows/organizations/:id')
  followOrganization(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.follows.followOrganization(user.id, id);
  }

  @Delete('follows/organizations/:id')
  unfollowOrganization(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.follows.unfollowOrganization(user.id, id);
  }
}

/** Classements, prédicateurs et partages (catalogue public, connexion facultative). */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('catalog')
export class CatalogSocialController {
  constructor(
    private readonly rankings: RankingsService,
    private readonly preachers: PreachersService,
    private readonly shares: SharesService,
  ) {}

  /**
   * Classements : trending, most_liked, most_shared, rising (fenêtre `days`, 7 par défaut),
   * filtrables par `theme`, `city`, `organizationId`. Chaque élément : présentation du
   * catalogue + `rank` + `metrics` ({ score, listeners, likes, openedShares, previousListeners? }).
   */
  @Get('rankings')
  getRankings(
    @Query() query: RankingsQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.rankings.rankings(query, user?.id);
  }

  /** Prédicateurs publics (au moins un enseignement visible), avec recherche et ordre aléatoire stable. */
  @Get('preachers')
  listPreachers(
    @Query() query: PreachersQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.preachers.list(query, user?.id);
  }

  /** Page Pasteur : profil, églises, abonnés, enseignements récents et séries. */
  @Get('preachers/:id')
  findPreacher(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PublicOrganizationQueryDto,
    @CurrentUser() user: AuthUser | undefined,
  ) {
    return this.preachers.findOne(id, user?.id, query.seed);
  }

  /**
   * Créer un lien de partage : renvoie `{ code, url, deepLink, teachingId, channel }`.
   * Le partage ne compte que lorsqu'il est ouvert par quelqu'un d'autre.
   */
  @Post('teachings/:id/shares')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  createShare(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShareDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    return this.shares.create(
      id,
      { userId: user?.id, deviceId: dto.deviceId, ip: req.ip },
      dto.channel,
    );
  }

  /**
   * Créer un lien de partage pour une série ou un podcast : renvoie
   * `{ code, url, deepLink, seriesId, channel }`. Même règle de comptage que pour un message.
   */
  @Post('series/:id/shares')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  createSeriesShare(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShareDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    return this.shares.createForSeries(
      id,
      { userId: user?.id, deviceId: dto.deviceId, ip: req.ip },
      dto.channel,
    );
  }
}

/** Ouverture d'un lien de partage depuis l'app (lien universel) : JSON. */
@ApiTags('Catalogue (app mobile)')
@Public()
@Controller('share')
export class ShareResolveController {
  constructor(private readonly shares: SharesService) {}

  /** Résout un code : `{ code, teachingId, seriesId, deepLink, teaching }` (ou `series` pour un lien de série), et compte l'ouverture. */
  @Get(':code')
  resolve(
    @Param('code') code: string,
    @Query() query: ResolveShareQueryDto,
    @CurrentUser() user: AuthUser | undefined,
    @Req() req: Request,
  ) {
    return this.shares.resolve(code, {
      userId: user?.id,
      deviceId: query.deviceId,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}

/** Page web publique d'un lien de partage : /s/:code (hors préfixe /api/v1). */
@Public()
@Controller('s')
export class SharePageController {
  private readonly androidStoreUrl?: string;
  private readonly iosStoreUrl?: string;

  constructor(
    private readonly shares: SharesService,
    config: ConfigService<Env, true>,
  ) {
    this.androidStoreUrl = config.get('ANDROID_STORE_URL', { infer: true });
    this.iosStoreUrl = config.get('IOS_STORE_URL', { infer: true });
  }

  @Get(':code')
  @ApiExcludeEndpoint()
  @Header('Cache-Control', 'no-store')
  async page(
    @Param('code') code: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const data = await this.shares.openInBrowser(code, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    const nonce = randomBytes(16).toString('base64');
    // Politique propre à cette page : images externes (pochette), styles et un seul script
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    res.type('html');
    if (!data) {
      res.status(404).send(renderShareNotFound());
      return;
    }
    res.status(200).send(
      renderSharePage(
        {
          ...data,
          androidStoreUrl: this.androidStoreUrl,
          iosStoreUrl: this.iosStoreUrl,
        },
        nonce,
      ),
    );
  }
}

/** Back-office : présentation publique des prédicateurs d'une église (ORG_ADMIN). */
@ApiTags('Organisations et branches')
@ApiBearerAuth()
@Controller('organizations/:orgId/preachers')
export class OrganizationPreachersController {
  constructor(private readonly preachers: PreachersService) {}

  /** Membres de l'équipe avec leur titre et leur bio. */
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.preachers.listForOrganization(user.id, orgId);
  }

  /** Modifier le titre (« Pasteur principal ») et la bio d'un membre de l'équipe. */
  @Patch(':userId')
  update(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdatePreacherProfileDto,
  ) {
    return this.preachers.updateForOrganization(user.id, orgId, userId, dto);
  }
}

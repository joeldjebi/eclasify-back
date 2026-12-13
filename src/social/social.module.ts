import { Module } from '@nestjs/common';
import { TeachingsModule } from '../teachings/teachings.module';
import { FollowsService } from './follows.service';
import { LikesService } from './likes.service';
import { PreachersService } from './preachers.service';
import { RankingsService } from './rankings.service';
import { SharesService } from './shares.service';
import {
  CatalogSocialController,
  MySocialController,
  OrganizationPreachersController,
  SharePageController,
  ShareResolveController,
} from './social.controller';

/** J'aime, partages suivis, abonnements, pages Pasteur et classements. */
@Module({
  imports: [TeachingsModule],
  controllers: [
    MySocialController,
    CatalogSocialController,
    ShareResolveController,
    SharePageController,
    OrganizationPreachersController,
  ],
  providers: [
    LikesService,
    SharesService,
    FollowsService,
    PreachersService,
    RankingsService,
  ],
})
export class SocialModule {}

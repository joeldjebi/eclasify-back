import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { LanguageInterceptor } from './common/i18n/request-language';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';
import { AccessModule } from './access/access.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { CommentsModule } from './comments/comments.module';
import { AuditModule } from './common/audit/audit.module';
import { validateEnv } from './config/env.validation';
import { CountriesModule } from './countries/countries.module';
import { HealthModule } from './health/health.module';
import { LivesModule } from './lives/lives.module';
import { MailModule } from './mail/mail.module';
import { HlsModule } from './media/hls/hls.module';
import { MediaModule } from './media/media.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PaymentsModule } from './payments/payments.module';
import { PrayerModule } from './prayer/prayer.module';
import { ServantsModule } from './servants/servants.module';
import { PlaybackModule } from './playback/playback.module';
import { PushModule } from './push/push.module';
import { PrismaModule } from './prisma/prisma.module';
import { ShopModule } from './shop/shop.module';
import { SmsModule } from './sms/sms.module';
import { SocialModule } from './social/social.module';
import { ExternalImageModule } from './common/external-image/external-image.module';
import { StorageModule } from './storage/storage.module';
import { DubbingModule } from './dubbing/dubbing.module';
import { ImportsModule } from './imports/imports.module';
import { SubtitlesModule } from './subtitles/subtitles.module';
import { TeachingsModule } from './teachings/teachings.module';
import { TestimoniesModule } from './testimonies/testimonies.module';
import { ThemesModule } from './themes/themes.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // Limite par défaut : 100 requêtes par minute et par adresse IP
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
      errorMessage: 'Trop de tentatives. Patientez un moment puis réessayez.',
    }),
    PrismaModule,
    AuditModule,
    SmsModule,
    MailModule,
    UsersModule,
    AccessModule,
    HealthModule,
    AuthModule,
    CountriesModule,
    OrganizationsModule,
    StorageModule,
    ExternalImageModule,
    MediaModule,
    HlsModule,
    TeachingsModule,
    SubtitlesModule,
    DubbingModule,
    ImportsModule,
    PlaybackModule,
    ThemesModule,
    SocialModule,
    CommentsModule,
    LivesModule,
    TestimoniesModule,
    PrayerModule,
    ServantsModule,
    PaymentsModule,
    ShopModule,
    PushModule,
    AdminModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    // Langue de la réponse (?lang, Accept-Language, users.locale, fr)
    { provide: APP_INTERCEPTOR, useClass: LanguageInterceptor },
  ],
})
export class AppModule {}

import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtModuleOptions, JwtSignOptions } from '@nestjs/jwt';
import { AccountDeletionService } from './account-deletion.service';
import { AuthController } from './auth.controller';
import { RecoveryService } from './recovery.service';
import { AuthService } from './auth.service';
import { EmailAuthService } from './email-auth.service';
import { EmailCodeService } from './email-code.service';
import { AvatarService } from './avatar.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { OtpService } from './otp.service';
import { ProfileService } from './profile.service';
import { TokenService } from './token.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: {
          expiresIn:
            config.getOrThrow<JwtSignOptions['expiresIn']>('JWT_ACCESS_TTL'),
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AvatarService,
    OtpService,
    ProfileService,
    TokenService,
    AccountDeletionService,
    RecoveryService,
    EmailAuthService,
    EmailCodeService,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AuthModule {}

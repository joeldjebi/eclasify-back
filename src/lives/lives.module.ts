import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import {
  AdminLivesController,
  ManageLivesController,
  PublicLivesController,
} from './lives.controller';
import { LivesSchedulerService } from './lives-scheduler.service';
import { LivesService } from './lives.service';
import { RealtimeGateway } from './realtime.gateway';

@Module({
  imports: [
    // Vérification (facultative) du jeton d'accès à la connexion temps réel
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      }),
    }),
  ],
  controllers: [
    PublicLivesController,
    ManageLivesController,
    AdminLivesController,
  ],
  providers: [LivesService, LivesSchedulerService, RealtimeGateway],
  exports: [LivesService, RealtimeGateway],
})
export class LivesModule {}

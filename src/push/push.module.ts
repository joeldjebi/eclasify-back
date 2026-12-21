import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import { FcmPushSender } from './fcm.sender';
import { LogPushSender } from './log.sender';
import { PushAudienceService } from './push-audience';
import { PushAutoService } from './push-auto.service';
import { PushCompanionService } from './push-companion.service';
import { PushCompanionStatsService } from './push-companion-stats.service';
import { PushController } from './push.controller';
import { PushNotifyService } from './push-notify.service';
import { PushService } from './push.service';
import { PUSH_SENDER, PushSender } from './push.types';
import { PushWorker } from './push-worker';

/** Pilote choisi par PUSH_DRIVER (log par défaut en développement et en tests : jamais d'appel réel). */
export function createPushSender(config: ConfigService<Env, true>): PushSender {
  const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true });
  const env = get('NODE_ENV');
  const dev = env === NodeEnv.Development || env === NodeEnv.Test;
  const driver = get('PUSH_DRIVER') ?? (dev ? 'log' : 'fcm');
  if (driver === 'fcm') {
    return new FcmPushSender({
      projectId: get('FIREBASE_PROJECT_ID'),
      serviceAccountFile: get('FIREBASE_SERVICE_ACCOUNT_FILE'),
      serviceAccountJson: get('FIREBASE_SERVICE_ACCOUNT_JSON'),
      timeoutMs: get('PUSH_TIMEOUT_MS'),
    });
  }
  return new LogPushSender(dev);
}

@Module({
  controllers: [PushController],
  providers: [
    {
      provide: PUSH_SENDER,
      inject: [ConfigService],
      useFactory: createPushSender,
    },
    PushService,
    PushAudienceService,
    PushAutoService,
    PushCompanionService,
    PushCompanionStatsService,
    PushWorker,
    PushNotifyService,
  ],
  exports: [
    PUSH_SENDER,
    PushAudienceService,
    PushWorker,
    PushNotifyService,
    PushCompanionStatsService,
  ],
})
export class PushModule {}

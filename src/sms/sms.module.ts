import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import { HttpSmsSender } from './drivers/http.sms';
import { LogSmsSender } from './drivers/log.sms';
import { MtargetSmsSender } from './drivers/mtarget.sms';
import { OrangeSmsSender } from './drivers/orange.sms';
import { TwilioSmsSender } from './drivers/twilio.sms';
import {
  SMS_RETRY_DELAYS,
  SMS_RETRY_DELAYS_MS,
  SmsService,
} from './sms.service';
import { SMS_SENDER, SmsSender } from './sms.types';

/** Pilote choisi par SMS_DRIVER (variables vérifiées au démarrage par validateEnv). */
export function createSmsSender(config: ConfigService<Env, true>): SmsSender {
  const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true });
  const timeoutMs = get('SMS_TIMEOUT_MS');
  switch (get('SMS_DRIVER')) {
    case 'orange':
      return new OrangeSmsSender({
        clientId: get('ORANGE_SMS_CLIENT_ID')!,
        clientSecret: get('ORANGE_SMS_CLIENT_SECRET')!,
        sender: get('ORANGE_SMS_SENDER')!,
        senderName: get('ORANGE_SMS_SENDER_NAME'),
        timeoutMs,
      });
    case 'twilio':
      return new TwilioSmsSender({
        accountSid: get('TWILIO_ACCOUNT_SID')!,
        authToken: get('TWILIO_AUTH_TOKEN')!,
        from: get('TWILIO_FROM'),
        messagingServiceSid: get('TWILIO_MESSAGING_SERVICE_SID'),
        timeoutMs,
      });
    case 'http':
      return new HttpSmsSender({
        url: get('SMS_HTTP_URL')!,
        token: get('SMS_HTTP_TOKEN'),
        timeoutMs,
      });
    case 'mtarget':
      return new MtargetSmsSender({
        url: get('MTARGET_URL')!,
        username: get('MTARGET_USERNAME')!,
        password: get('MTARGET_PASSWORD')!,
        sender: get('MTARGET_SENDER')!,
        timeoutSec: get('MTARGET_TIMEOUT'),
        verifySsl: get('MTARGET_VERIFY_SSL'),
      });
    default: {
      // Contenu en clair seulement en développement et en tests
      const env = get('NODE_ENV');
      return new LogSmsSender(
        env === NodeEnv.Development || env === NodeEnv.Test,
      );
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: SMS_SENDER,
      inject: [ConfigService],
      useFactory: createSmsSender,
    },
    { provide: SMS_RETRY_DELAYS, useValue: SMS_RETRY_DELAYS_MS },
    SmsService,
  ],
  exports: [SmsService],
})
export class SmsModule {}

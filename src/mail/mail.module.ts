import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CampaignWorker } from './campaign-worker';
import { Env, NodeEnv } from '../config/env.validation';
import {
  LogMailSender,
  MAIL_SENDER,
  MailSender,
  MailService,
  SmtpMailSender,
} from './mail.service';

export function createMailSender(config: ConfigService<Env, true>): MailSender {
  const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true });
  if (get('MAIL_DRIVER') === 'smtp') {
    return new SmtpMailSender({
      host: get('MAIL_HOST')!,
      port: get('MAIL_PORT'),
      secure: get('MAIL_SECURE'),
      user: get('MAIL_USER'),
      pass: get('MAIL_PASS'),
      from: get('MAIL_FROM'),
    });
  }
  const env = get('NODE_ENV');
  return new LogMailSender(env === NodeEnv.Development || env === NodeEnv.Test);
}

@Global()
@Module({
  providers: [
    {
      provide: MAIL_SENDER,
      inject: [ConfigService],
      useFactory: createMailSender,
    },
    MailService,
    CampaignWorker,
  ],
  exports: [MailService, CampaignWorker],
})
export class MailModule {}

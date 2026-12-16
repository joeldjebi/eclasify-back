import { Logger } from '@nestjs/common';
import { PushMessage, PushResult, PushSender } from './push.types';

/** Pilote « log » : aucun appel réseau, la notification est seulement écrite dans les journaux. */
export class LogPushSender implements PushSender {
  readonly name = 'log';
  readonly available = true;
  private readonly logger = new Logger('Push');

  constructor(private readonly revealContent: boolean) {}

  send(message: PushMessage): Promise<PushResult> {
    const token = `${message.token.slice(0, 6)}•••`;
    this.logger.log(
      this.revealContent
        ? `[Push non envoyé — pilote log] ${token} · ${message.title} · ${message.body} · ${JSON.stringify(message.data)}`
        : `[Push non envoyé — pilote log] ${token} · ${message.data.campaignId ?? message.data.type ?? ''}`,
    );
    return Promise.resolve({ ok: true });
  }
}

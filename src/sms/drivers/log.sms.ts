import { Logger } from '@nestjs/common';
import { maskCodes, maskPhone, SmsSender } from '../sms.types';

/**
 * Pilote « log » : n'envoie rien, écrit le message dans les journaux.
 * Développement et tests uniquement (refusé en production par la validation de la configuration).
 * Hors développement/tests, le numéro et les codes sont masqués.
 */
export class LogSmsSender implements SmsSender {
  readonly name = 'log';
  private readonly logger = new Logger('SMS');

  constructor(private readonly revealContent: boolean) {}

  send(to: string, message: string): Promise<void> {
    if (this.revealContent) {
      this.logger.log(`[SMS non envoyé — pilote log] ${to} : ${message}`);
    } else {
      this.logger.log(
        `[SMS non envoyé — pilote log] ${maskPhone(to)} : ${maskCodes(message)}`,
      );
    }
    return Promise.resolve();
  }
}

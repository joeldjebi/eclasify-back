import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import {
  maskCodes,
  maskPhone,
  SMS_SENDER,
  SmsSendError,
  SmsSender,
} from './sms.types';

/** Attentes avant la 2e puis la 3e tentative (2 nouvelles tentatives au total). */
export const SMS_RETRY_DELAYS_MS = [1_000, 4_000];

/** Délais entre tentatives, remplaçables dans les tests. */
export const SMS_RETRY_DELAYS = Symbol('SMS_RETRY_DELAYS');

/**
 * Envoi des SMS en arrière-plan : la requête HTTP qui le déclenche n'attend pas le fournisseur
 * (réponse rapide et identique, que l'envoi réussisse ou non). Chaque envoi est réessayé
 * 2 fois (attente croissante) ; un échec définitif est journalisé et tracé dans l'audit,
 * sans le contenu du message ni le numéro complet.
 */
@Injectable()
export class SmsService implements OnApplicationShutdown {
  private readonly logger = new Logger(SmsService.name);
  private readonly pending = new Set<Promise<boolean>>();

  constructor(
    @Inject(SMS_SENDER) private readonly sender: SmsSender,
    private readonly audit: AuditService,
    @Inject(SMS_RETRY_DELAYS) private readonly delays: number[],
  ) {}

  get driver(): string {
    return this.sender.name;
  }

  /** Programme l'envoi et rend la main tout de suite. [purpose] : motif (audit). */
  queue(to: string, message: string, purpose = 'otp'): void {
    const task = this.deliver(to, message, purpose).finally(() =>
      this.pending.delete(task),
    );
    this.pending.add(task);
  }

  /** Envoie avec nouvelles tentatives ; renvoie false après un échec définitif (ne lève jamais). */
  async deliver(
    to: string,
    message: string,
    purpose = 'otp',
  ): Promise<boolean> {
    let lastError: unknown;
    const maxAttempts = this.delays.length + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.sender.send(to, message);
        return true;
      } catch (error) {
        lastError = error;
        const retryable = !(error instanceof SmsSendError) || error.retryable;
        this.logger.warn(
          `Échec d'envoi SMS (${this.sender.name}, tentative ${attempt}/${maxAttempts}) vers ${maskPhone(to)} : ${this.describe(error)}`,
        );
        if (!retryable || attempt === maxAttempts) {
          await this.fail(to, purpose, attempt, error);
          return false;
        }
        await new Promise((r) => setTimeout(r, this.delays[attempt - 1]));
      }
    }
    await this.fail(to, purpose, maxAttempts, lastError);
    return false;
  }

  /** Attend la fin des envois en cours (tests, arrêt du serveur). */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  async onApplicationShutdown() {
    await this.flush();
  }

  private describe(error: unknown): string {
    return maskCodes(error instanceof Error ? error.message : String(error));
  }

  private async fail(
    to: string,
    purpose: string,
    attempts: number,
    error: unknown,
  ) {
    const reason = this.describe(error);
    this.logger.error(
      `SMS non envoyé (${this.sender.name}) vers ${maskPhone(to)} après ${attempts} tentative(s) : ${reason}`,
    );
    await this.audit
      .log({
        action: 'sms.failed',
        entityType: 'sms',
        data: {
          driver: this.sender.name,
          to: maskPhone(to),
          purpose,
          attempts,
          status: error instanceof SmsSendError ? (error.status ?? null) : null,
          error: reason.slice(0, 300),
        },
      })
      .catch(() => undefined);
  }
}

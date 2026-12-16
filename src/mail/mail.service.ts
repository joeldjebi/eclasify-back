import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { AuditService } from '../common/audit/audit.service';
import { maskCodes } from '../sms/sms.types';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Version HTML (modèles Eclesify) ; `text` reste la version texte brut */
  html?: string;
  /** Adresse de réponse (facultative ; par défaut, aucune) */
  replyTo?: string;
}

/** Pilote d'envoi d'e-mails, indépendant du fournisseur. */
export interface MailSender {
  readonly name: string;
  send(message: MailMessage): Promise<void>;
  /** Libère les connexions du pilote (arrêt du serveur). */
  close?(): void;
}

/** Délai maximal d'un envoi immédiat (e-mail de test, file des campagnes). */
export const SEND_TIMEOUT_MS = 20_000;

/** L'envoi n'a pas abouti dans le délai : le fournisseur n'a pas répondu à temps. */
export class MailTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Délai dépassé : aucune réponse après ${timeoutMs} ms`);
    this.name = 'MailTimeoutError';
  }
}

/** Rejette avec `MailTimeoutError` si `work` ne se termine pas dans `ms` (le minuteur est toujours libéré). */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailTimeoutError(ms)), ms);
  });
  // Si le délai gagne, l'échec tardif de `work` ne doit pas devenir une erreur non gérée
  work.catch(() => undefined);
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export const MAIL_SENDER = Symbol('MAIL_SENDER');

/** Masque une adresse : a•••@exemple.com. */
/** Masque les jetons des liens (…?token=abc → …?token=•••) dans les journaux. */
export function maskTokens(text: string): string {
  return text.replace(/token=[\w-]+/g, 'token=•••');
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

/** Pilote « log » : écrit l'e-mail dans les journaux (codes masqués hors développement/tests). */
export class LogMailSender implements MailSender {
  readonly name = 'log';
  private readonly logger = new Logger('Mail');
  constructor(private readonly revealContent: boolean) {}

  send({ to, subject, text }: MailMessage): Promise<void> {
    this.logger.log(
      this.revealContent
        ? `[E-mail non envoyé — pilote log] ${to} · ${subject}\n${text}`
        : `[E-mail non envoyé — pilote log] ${maskEmail(to)} · ${subject}\n${maskCodes(maskTokens(text))}`,
    );
    return Promise.resolve();
  }
}

export interface SmtpOptions {
  host: string;
  port: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  /** Délais en ms (par défaut 8 s / 8 s / 15 s) : jamais d'attente illimitée */
  connectionTimeout?: number;
  greetingTimeout?: number;
  socketTimeout?: number;
}

/** Pilote SMTP (nodemailer) : n'importe quel fournisseur (Brevo, Mailjet, SES, Gmail Workspace…). */
export class SmtpMailSender implements MailSender {
  readonly name = 'smtp';
  private readonly transport: Transporter;

  constructor(
    private readonly options: SmtpOptions,
    transport?: Transporter,
  ) {
    this.transport =
      transport ??
      createTransport({
        host: options.host,
        port: options.port,
        secure: options.secure ?? options.port === 465,
        auth: options.user
          ? { user: options.user, pass: options.pass ?? '' }
          : undefined,
        connectionTimeout: options.connectionTimeout ?? 8_000,
        greetingTimeout: options.greetingTimeout ?? 8_000,
        socketTimeout: options.socketTimeout ?? 15_000,
      });
  }

  /** Ferme les connexions éventuellement restées ouvertes. */
  close(): void {
    this.transport.close();
  }

  async send({ to, subject, text, html, replyTo }: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.options.from,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      ...(replyTo ? { replyTo } : {}),
    });
  }
}

/** Envoi en arrière-plan, avec 2 nouvelles tentatives ; échec journalisé et tracé dans l'audit. */
@Injectable()
export class MailService implements OnApplicationShutdown {
  private readonly logger = new Logger(MailService.name);
  private readonly pending = new Set<Promise<void>>();

  constructor(
    @Inject(MAIL_SENDER) private readonly sender: MailSender,
    private readonly audit: AuditService,
  ) {}

  queue(message: MailMessage, purpose = 'mail'): void {
    const task = this.deliver(message, purpose).finally(() =>
      this.pending.delete(task),
    );
    this.pending.add(task);
  }

  /**
   * Envoi immédiat, une seule tentative : l'erreur remonte à l'appelant (file des campagnes,
   * e-mail de test). Aucune donnée sensible dans le message d'erreur renvoyé.
   */
  async sendNow(
    message: MailMessage,
    timeoutMs = SEND_TIMEOUT_MS,
  ): Promise<void> {
    await withTimeout(this.sender.send(message), timeoutMs);
  }

  /** Nom du pilote actif (log, smtp). */
  get driver(): string {
    return this.sender.name;
  }

  private async deliver(message: MailMessage, purpose: string) {
    const delays = [1_000, 4_000];
    for (let attempt = 1; ; attempt++) {
      try {
        await this.sender.send(message);
        return;
      } catch (error) {
        const reason = maskCodes(
          error instanceof Error ? error.message : String(error),
        );
        if (attempt > delays.length) {
          this.logger.error(
            `E-mail non envoyé (${this.sender.name}) à ${maskEmail(message.to)} : ${reason}`,
          );
          await this.audit
            .log({
              action: 'mail.failed',
              entityType: 'mail',
              data: {
                driver: this.sender.name,
                to: maskEmail(message.to),
                purpose,
                error: reason.slice(0, 300),
              },
            })
            .catch(() => undefined);
          return;
        }
        await new Promise((r) => setTimeout(r, delays[attempt - 1]));
      }
    }
  }

  async flush(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  async onApplicationShutdown() {
    await this.flush();
    this.sender.close?.();
  }
}

import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../common/audit/audit.service';
import { AppLanguage, isAppLanguage } from '../common/i18n/language';
import { currentLanguage } from '../common/i18n/request-language';
import { Env } from '../config/env.validation';
import { AuthTokenPurpose, UserStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import {
  RESET_TTL_MINUTES,
  VERIFY_TTL_HOURS,
  renderPasswordChanged,
  renderPasswordReset,
  renderVerifyEmail,
} from '../mail/templates';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from './password';
import { TooManyCodesException } from './otp.service';

/** Un e-mail par minute et 5 par heure au plus, par compte et par type de lien. */
export const LINK_COOLDOWN_SEC = 60;
export const LINK_MAX_PER_HOUR = 5;

const FORGOT_MESSAGE: Record<AppLanguage, string> = {
  fr: 'Si un compte Eclesify utilise cette adresse, un e-mail vient d’y être envoyé. Pensez à regarder dans les courriers indésirables.',
  en: 'If an Eclesify account uses this address, an email has just been sent to it. Remember to check your spam folder.',
};

const MSG_EXPIRED = 'Ce lien a expiré. Demandez-en un nouveau.';
const MSG_USED =
  'Ce lien a déjà été utilisé. Demandez-en un nouveau si besoin.';
const MSG_REPLACED =
  'Ce lien n’est plus valable : un lien plus récent a été envoyé. Utilisez le dernier e-mail reçu.';
const MSG_INVALID = 'Ce lien n’est pas valide. Demandez-en un nouveau.';

type LinkProblem =
  'TOKEN_EXPIRED' | 'TOKEN_USED' | 'TOKEN_REPLACED' | 'TOKEN_INVALID';

function linkError(problem: LinkProblem): BadRequestException {
  const message =
    problem === 'TOKEN_EXPIRED'
      ? MSG_EXPIRED
      : problem === 'TOKEN_USED'
        ? MSG_USED
        : problem === 'TOKEN_REPLACED'
          ? MSG_REPLACED
          : MSG_INVALID;
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    code: problem,
    message,
  });
}

interface MailTarget {
  id: string;
  email: string;
  firstName: string | null;
  locale: string | null;
  isSuperAdmin: boolean;
}

/**
 * Liens à usage unique envoyés par e-mail : mot de passe oublié et vérification de l'adresse.
 * Le jeton (32 octets aléatoires) n'est jamais stocké : seul son hash SHA-256 l'est.
 */
@Injectable()
export class EmailAuthService {
  private readonly logger = new Logger(EmailAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Langue des e-mails : celle du compte, sinon celle de la requête. */
  private language(user: { locale: string | null }): AppLanguage {
    return isAppLanguage(user.locale) ? user.locale : currentLanguage();
  }

  private link(user: { isSuperAdmin: boolean }, path: string, token: string) {
    const base = this.config
      .get(user.isSuperAdmin ? 'SA_APP_URL' : 'PRO_APP_URL', { infer: true })
      .replace(/\/+$/, '');
    return `${base}${path}?token=${encodeURIComponent(token)}`;
  }

  /**
   * Crée un lien (le précédent du même type est invalidé). Renvoie null si les limites
   * d'envoi (1 par minute, 5 par heure) sont atteintes ; [retryAfterSec] dit alors quand réessayer.
   */
  private async issue(
    user: { id: string },
    purpose: AuthTokenPurpose,
    email: string,
    ttlMs: number,
  ): Promise<{ token: string } | { retryAfterSec: number }> {
    const token = randomBytes(32).toString('base64url');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`auth-link:${purpose}:${user.id}`}))`;
      const now = Date.now();
      const recent = await tx.authToken.findMany({
        where: {
          userId: user.id,
          purpose,
          createdAt: { gt: new Date(now - 3_600_000) },
        },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const last = recent.at(-1);
      if (last) {
        const wait = last.createdAt.getTime() + LINK_COOLDOWN_SEC * 1000 - now;
        if (wait > 0) return { retryAfterSec: Math.ceil(wait / 1000) };
      }
      if (recent.length >= LINK_MAX_PER_HOUR) {
        return {
          retryAfterSec: Math.ceil(
            (recent[0].createdAt.getTime() + 3_600_000 - now) / 1000,
          ),
        };
      }
      // Un seul lien valable à la fois : le précédent est marqué « remplacé »
      await tx.authToken.updateMany({
        where: { userId: user.id, purpose, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.authToken.create({
        data: {
          userId: user.id,
          purpose,
          tokenHash: this.hash(token),
          email,
          expiresAt: new Date(now + ttlMs),
        },
      });
      return { token };
    });
  }

  private async consume(token: string, purpose: AuthTokenPurpose) {
    const row = await this.prisma.authToken.findUnique({
      where: { tokenHash: this.hash(token) },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            locale: true,
            isSuperAdmin: true,
            status: true,
            emailVerifiedAt: true,
          },
        },
      },
    });
    if (!row || row.purpose !== purpose) throw linkError('TOKEN_INVALID');
    if (row.usedAt) throw linkError('TOKEN_USED');
    if (row.consumedAt) throw linkError('TOKEN_REPLACED');
    if (row.expiresAt <= new Date()) throw linkError('TOKEN_EXPIRED');
    if (
      row.user.status !== UserStatus.ACTIVE ||
      row.user.email?.toLowerCase() !== row.email.toLowerCase()
    ) {
      throw linkError('TOKEN_INVALID');
    }
    // Usage unique, même sous requêtes simultanées
    const { count } = await this.prisma.authToken.updateMany({
      where: { id: row.id, consumedAt: null, usedAt: null },
      data: { consumedAt: new Date(), usedAt: new Date() },
    });
    if (count === 0) throw linkError('TOKEN_USED');
    return row;
  }

  // ── Mot de passe oublié ───────────────────

  /** Réponse identique que l'adresse soit connue ou non (aucune révélation de compte). */
  async forgotPassword(emailInput: string) {
    const lang = currentLanguage();
    const response = {
      message: FORGOT_MESSAGE[lang],
      retryAfterSec: LINK_COOLDOWN_SEC,
    };
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email, status: UserStatus.ACTIVE, passwordHash: { not: null } },
      select: {
        id: true,
        email: true,
        firstName: true,
        locale: true,
        isSuperAdmin: true,
      },
    });
    if (!user?.email) return response;

    const issued = await this.issue(
      user,
      AuthTokenPurpose.PASSWORD_RESET,
      user.email,
      RESET_TTL_MINUTES * 60_000,
    );
    // Limite atteinte : même réponse, mais pas de nouvel e-mail
    if (!('token' in issued)) return response;

    const rendered = renderPasswordReset({
      lang: this.language(user),
      name: user.firstName,
      url: this.link(user, '/reinitialiser', issued.token),
    });
    this.mail.queue({ to: user.email, ...rendered }, 'password_reset');
    await this.audit.log({
      actorId: user.id,
      action: 'auth.password_forgot',
      entityType: 'user',
      entityId: user.id,
    });
    return response;
  }

  /**
   * Nouveau mot de passe grâce au lien : toutes les sessions sont fermées (jetons de
   * renouvellement supprimés), l'action est auditée et un e-mail de confirmation part.
   */
  async resetPassword(token: string, password: string) {
    const row = await this.consume(token, AuthTokenPurpose.PASSWORD_RESET);
    const user = row.user;
    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          // Le lien reçu prouve que l'adresse est bien la sienne
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
        },
      }),
      this.prisma.refreshToken.deleteMany({ where: { userId: user.id } }),
      // Les autres liens de réinitialisation en attente ne servent plus
      this.prisma.authToken.updateMany({
        where: {
          userId: user.id,
          purpose: AuthTokenPurpose.PASSWORD_RESET,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      }),
    ]);
    await this.audit.log({
      actorId: user.id,
      action: 'auth.password_reset',
      entityType: 'user',
      entityId: user.id,
    });
    if (user.email) {
      this.mail.queue(
        {
          to: user.email,
          ...renderPasswordChanged({
            lang: this.language(user),
            name: user.firstName,
          }),
        },
        'password_changed',
      );
    }
    return { reset: true };
  }

  /** E-mail « mot de passe modifié » (changement depuis le profil). */
  notifyPasswordChanged(user: {
    email: string | null;
    firstName: string | null;
    locale: string | null;
  }) {
    if (!user.email) return;
    this.mail.queue(
      {
        to: user.email,
        ...renderPasswordChanged({
          lang: this.language(user),
          name: user.firstName,
        }),
      },
      'password_changed',
    );
  }

  // ── Vérification de l'adresse ─────────────

  /**
   * Envoie le lien de vérification (24 h). [strict] : lève un 429 si les limites sont atteintes
   * (bouton « Renvoyer l'e-mail ») ; sinon l'envoi est silencieusement ignoré.
   */
  async sendVerification(user: MailTarget, strict = false) {
    const issued = await this.issue(
      user,
      AuthTokenPurpose.EMAIL_VERIFY,
      user.email,
      VERIFY_TTL_HOURS * 3_600_000,
    );
    if (!('token' in issued)) {
      if (strict) {
        const sec = issued.retryAfterSec;
        throw new TooManyCodesException(
          sec <= LINK_COOLDOWN_SEC
            ? `Patientez ${sec} s avant de demander un nouvel e-mail.`
            : `Trop d’e-mails demandés pour cette adresse. Réessayez dans ${Math.ceil(sec / 60)} min.`,
          sec,
        );
      }
      return { sent: false, retryAfterSec: issued.retryAfterSec };
    }
    this.mail.queue(
      {
        to: user.email,
        ...renderVerifyEmail({
          lang: this.language(user),
          name: user.firstName,
          url: this.link(user, '/verifier-email', issued.token),
        }),
      },
      'email_verify',
    );
    return { sent: true, retryAfterSec: LINK_COOLDOWN_SEC };
  }

  /** Renvoie le lien de vérification au compte connecté. */
  async resend(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        locale: true,
        isSuperAdmin: true,
        emailVerifiedAt: true,
      },
    });
    if (!user.email) {
      throw new BadRequestException(
        'Ajoutez d’abord une adresse e-mail à votre compte.',
      );
    }
    if (user.emailVerifiedAt) return { alreadyVerified: true, sent: false };
    const result = await this.sendVerification(
      { ...user, email: user.email },
      true,
    );
    return { alreadyVerified: false, ...result };
  }

  /** Confirme l'adresse grâce au lien (utilisable depuis n'importe quel navigateur). */
  async verifyEmail(token: string) {
    const row = await this.consume(token, AuthTokenPurpose.EMAIL_VERIFY);
    await this.prisma.user.update({
      where: { id: row.user.id },
      data: { emailVerifiedAt: new Date() },
    });
    await this.audit.log({
      actorId: row.user.id,
      action: 'auth.email_verified',
      entityType: 'user',
      entityId: row.user.id,
    });
    return { verified: true, email: row.user.email };
  }
}

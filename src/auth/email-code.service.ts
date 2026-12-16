import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { AppLanguage, isAppLanguage } from '../common/i18n/language';
import { currentLanguage } from '../common/i18n/request-language';
import { Env } from '../config/env.validation';
import { EmailCodePurpose, UserStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { LOGIN_CODE_TTL_MINUTES, renderLoginCode } from '../mail/templates';
import { PrismaService } from '../prisma/prisma.service';
import { AccountDeletionService } from './account-deletion.service';
import { isBackofficeAccount } from './jwt-auth.guard';
import { TooManyCodesException } from './otp.service';
import { TokenService } from './token.service';

export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_MINUTES = LOGIN_CODE_TTL_MINUTES;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
/** Un code par minute et 5 par heure au plus, par adresse et par motif. */
export const EMAIL_CODE_COOLDOWN_SEC = 60;
export const EMAIL_CODE_MAX_PER_HOUR = 5;

const REQUEST_MESSAGE: Record<AppLanguage, string> = {
  fr: 'Si cette adresse est valide, un code vient de lui être envoyé. Pensez à regarder dans les courriers indésirables.',
  en: 'If this address is valid, a code has just been sent to it. Remember to check your spam folder.',
};

const MSG_EXPIRED = 'Ce code a expiré. Demandez-en un nouveau.';
const MSG_WRONG = 'Ce code n’est pas le bon. Vérifiez-le et réessayez.';
const MSG_EXHAUSTED = 'Trop d’essais. Demandez un nouveau code.';

type CodeProblem = 'CODE_EXPIRED' | 'CODE_INVALID' | 'CODE_EXHAUSTED';

/** 400 avec un `code` lisible par les clients (jamais 401 : ce n'est pas une session expirée). */
function codeError(problem: CodeProblem): BadRequestException {
  const message =
    problem === 'CODE_EXPIRED'
      ? MSG_EXPIRED
      : problem === 'CODE_INVALID'
        ? MSG_WRONG
        : MSG_EXHAUSTED;
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    code: problem,
    message,
  });
}

/**
 * Codes à 6 chiffres envoyés par e-mail : connexion ou inscription (site, back-office) et ajout
 * de l'e-mail à un compte existant. Seul le hash (HMAC) du code est stocké ; chaque nouvelle
 * demande invalide le précédent ; 5 essais au plus ; valable 10 minutes.
 */
@Injectable()
export class EmailCodeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly mail: MailService,
    private readonly tokens: TokenService,
    private readonly deletion: AccountDeletionService,
    private readonly audit: AuditService,
  ) {}

  private hash(email: string, purpose: EmailCodePurpose, code: string) {
    return createHmac('sha256', this.config.get('OTP_SECRET', { infer: true }))
      .update(`email:${purpose}:${email}:${code}`)
      .digest('hex');
  }

  private async issue(
    email: string,
    purpose: EmailCodePurpose,
    userId: string | null,
  ): Promise<{ code: string }> {
    const code = randomInt(0, 10 ** EMAIL_CODE_LENGTH)
      .toString()
      .padStart(EMAIL_CODE_LENGTH, '0');
    await this.prisma.$transaction(async (tx) => {
      // Un seul calcul à la fois par adresse et par motif
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`email-code:${purpose}:${email}`}))`;
      const now = Date.now();
      const recent = await tx.emailCode.findMany({
        where: {
          email,
          purpose,
          createdAt: { gt: new Date(now - 3_600_000) },
        },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const last = recent.at(-1);
      if (last) {
        const waitMs =
          last.createdAt.getTime() + EMAIL_CODE_COOLDOWN_SEC * 1000 - now;
        if (waitMs > 0) {
          const sec = Math.ceil(waitMs / 1000);
          throw new TooManyCodesException(
            `Patientez ${sec} s avant de demander un nouveau code.`,
            sec,
          );
        }
      }
      if (recent.length >= EMAIL_CODE_MAX_PER_HOUR) {
        const sec = Math.ceil(
          (recent[0].createdAt.getTime() + 3_600_000 - now) / 1000,
        );
        throw new TooManyCodesException(
          `Trop de codes demandés pour cette adresse. Réessayez dans ${Math.ceil(sec / 60)} min.`,
          sec,
        );
      }
      // Un seul code valide à la fois : le précédent est remplacé
      await tx.emailCode.updateMany({
        where: { email, purpose, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.emailCode.create({
        data: {
          purpose,
          email,
          userId,
          codeHash: this.hash(email, purpose, code),
          expiresAt: new Date(now + EMAIL_CODE_TTL_MINUTES * 60_000),
        },
      });
    });
    return { code };
  }

  /** Vérifie le code et le consomme s'il est bon. Lève 400 `CODE_EXPIRED | CODE_INVALID | CODE_EXHAUSTED`. */
  private async check(
    email: string,
    purpose: EmailCodePurpose,
    code: string,
    userId?: string,
  ): Promise<void> {
    const row = await this.prisma.emailCode.findFirst({
      where: {
        email,
        purpose,
        consumedAt: null,
        ...(userId ? { userId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || row.expiresAt <= new Date()) throw codeError('CODE_EXPIRED');
    if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
      throw codeError('CODE_EXHAUSTED');
    }
    const expected = Buffer.from(row.codeHash, 'hex');
    const actual = Buffer.from(this.hash(email, purpose, code), 'hex');
    if (!timingSafeEqual(expected, actual)) {
      await this.prisma.emailCode.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      throw codeError(
        row.attempts + 1 >= EMAIL_CODE_MAX_ATTEMPTS
          ? 'CODE_EXHAUSTED'
          : 'CODE_INVALID',
      );
    }
    // Usage unique, même sous requêtes simultanées
    const { count } = await this.prisma.emailCode.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (count === 0) throw codeError('CODE_EXPIRED');
  }

  private language(user?: { locale: string | null } | null): AppLanguage {
    return user && isAppLanguage(user.locale) ? user.locale : currentLanguage();
  }

  // ── Connexion et inscription ───────────────

  /**
   * Envoie un code. Réponse identique que l'adresse ait un compte ou non (le code est créé et
   * limité de la même façon dans les deux cas). Un compte suspendu ne reçoit rien.
   */
  async requestLogin(emailInput: string) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { status: true, locale: true },
    });
    const { code } = await this.issue(email, EmailCodePurpose.LOGIN, null);
    if (!user || user.status === UserStatus.ACTIVE) {
      this.mail.queue(
        {
          to: email,
          ...renderLoginCode({ lang: this.language(user), code }),
        },
        'email_code',
      );
    }
    return {
      message: REQUEST_MESSAGE[currentLanguage()],
      retryAfterSec: EMAIL_CODE_COOLDOWN_SEC,
      codeLength: EMAIL_CODE_LENGTH,
    };
  }

  /**
   * Valide le code et ouvre une session. Adresse inconnue : le compte est créé (inscription),
   * l'adresse étant prouvée par le code. `isNew` et `profileComplete` disent si le client doit
   * demander le prénom et le nom.
   */
  async verifyLogin(emailInput: string, code: string) {
    const email = emailInput.trim().toLowerCase();
    await this.check(email, EmailCodePurpose.LOGIN, code);

    let user = await this.prisma.user.findUnique({ where: { email } });
    let isNew = false;
    if (user && user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException('Ce compte est suspendu.');
    }
    if (user && !user.emailVerifiedAt) {
      if (isBackofficeAccount(user)) {
        // Compte créé avec un mot de passe et jamais vérifié : le code prouve que l'adresse est
        // bien à celui qui la lit. Le mot de passe (peut-être posé par un tiers) et les sessions
        // ouvertes avant sont retirés.
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { emailVerifiedAt: new Date(), passwordHash: null },
        });
        await this.prisma.refreshToken.deleteMany({
          where: { userId: user.id },
        });
      } else {
        // Adresse saisie sur un autre compte sans jamais être prouvée : elle revient à son
        // véritable propriétaire, qui obtient un compte à lui.
        await this.prisma.user.update({
          where: { id: user.id },
          data: { email: null },
        });
        user = null;
      }
    }
    if (!user) {
      isNew = true;
      user = await this.prisma.user.create({
        data: { email, emailVerifiedAt: new Date() },
      });
      await this.audit.log({
        actorId: user.id,
        action: 'auth.email_signup',
        entityType: 'user',
        entityId: user.id,
      });
    }

    const deletionCancelled = await this.deletion.cancel(user.id, 'email_code');
    const session = await this.tokens.issue(user.id);
    return {
      ...session,
      ...(deletionCancelled ? { deletionCancelled } : {}),
      isNew,
      profileComplete: Boolean(user.firstName && user.lastName),
    };
  }

  // ── Ajout de l'e-mail à un compte existant ─

  private async assertEmailFree(userId: string, email: string) {
    const owner = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (owner && owner.id !== userId) {
      throw new ConflictException(
        'Cette adresse e-mail est déjà utilisée par un autre compte.',
      );
    }
  }

  /** Étape 1 : envoie un code à la nouvelle adresse. */
  async requestChange(userId: string, emailInput: string) {
    const email = emailInput.trim().toLowerCase();
    await this.assertEmailFree(userId, email);
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { locale: true },
    });
    const { code } = await this.issue(
      email,
      EmailCodePurpose.EMAIL_CHANGE,
      userId,
    );
    this.mail.queue(
      {
        to: email,
        ...renderLoginCode({
          lang: this.language(me),
          code,
          purpose: 'change',
        }),
      },
      'email_change_code',
    );
    return {
      email,
      retryAfterSec: EMAIL_CODE_COOLDOWN_SEC,
      codeLength: EMAIL_CODE_LENGTH,
    };
  }

  /** Étape 2 : enregistre l'adresse, vérifiée. */
  async confirmChange(userId: string, code: string) {
    const pending = await this.prisma.emailCode.findFirst({
      where: {
        userId,
        purpose: EmailCodePurpose.EMAIL_CHANGE,
        consumedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: { email: true },
    });
    if (!pending) throw codeError('CODE_EXPIRED');
    const email = pending.email;
    await this.assertEmailFree(userId, email);
    await this.check(email, EmailCodePurpose.EMAIL_CHANGE, code, userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: { email, emailVerifiedAt: new Date() },
    });
    await this.audit.log({
      actorId: userId,
      action: 'profile.email_added',
      entityType: 'user',
      entityId: userId,
    });
    return { email, emailVerified: true };
  }
}

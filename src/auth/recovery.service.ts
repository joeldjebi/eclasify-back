import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../common/audit/audit.service';
import { Env } from '../config/env.validation';
import { UserStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { AccountDeletionService } from './account-deletion.service';
import {
  RecoveryCheckDto,
  RecoveryRequestDto,
  RecoveryVerifyDto,
} from './dto/account.dto';
import { OtpService } from './otp.service';
import { TokenService } from './token.service';

/** Code envoyé par e-mail : 6 chiffres, valable 15 minutes. */
export const RECOVERY_CODE_LENGTH = 6;
export const RECOVERY_CODE_TTL_MINUTES = 15;
/** Un e-mail par minute et 5 par heure au plus pour un même compte. */
export const RECOVERY_COOLDOWN_SEC = 60;
export const RECOVERY_MAX_PER_HOUR = 5;

/** Réponse identique que l'adresse existe ou non (pas de révélation des comptes). */
const GENERIC_REQUEST_MESSAGE =
  'Si un compte Eclesify utilise cette adresse, un code vient d’y être envoyé. Pensez à regarder dans les courriers indésirables.';
const INVALID_CODE = 'Code invalide ou expiré.';

/**
 * Récupération d'un compte dont le numéro est perdu, grâce à l'e-mail de secours du profil :
 * 1. POST /auth/recovery/request {email} → code à 6 chiffres par e-mail (si le compte existe) ;
 * 2. POST /auth/recovery/check {email, code} → vérifie le code (facultatif, pour l'affichage) ;
 * 3. POST /auth/otp/request sur le nouveau numéro, puis
 *    POST /auth/recovery/verify {email, code, country, newPhone, phoneCode}
 *    → le nouveau numéro remplace l'ancien, les autres sessions sont fermées, une session s'ouvre.
 */
@Injectable()
export class RecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly deletion: AccountDeletionService,
  ) {}

  private hash(userId: string, code: string): string {
    return createHmac('sha256', this.config.get('OTP_SECRET', { infer: true }))
      .update(`recovery:${userId}:${code}`)
      .digest('hex');
  }

  private activeUser(email: string) {
    return this.prisma.user.findFirst({
      where: { email, status: UserStatus.ACTIVE },
      select: { id: true, email: true },
    });
  }

  async request(dto: RecoveryRequestDto) {
    const response = {
      message: GENERIC_REQUEST_MESSAGE,
      retryAfterSec: RECOVERY_COOLDOWN_SEC,
    };
    const user = await this.activeUser(dto.email);
    if (!user?.email) return response;

    const code = randomInt(0, 10 ** RECOVERY_CODE_LENGTH)
      .toString()
      .padStart(RECOVERY_CODE_LENGTH, '0');
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`recovery:${user.id}`}))`;
      const now = Date.now();
      const recent = await tx.recoveryCode.findMany({
        where: {
          userId: user.id,
          createdAt: { gt: new Date(now - 3_600_000) },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      // Limites atteintes : même réponse, mais pas de nouvel e-mail
      if (
        recent.length >= RECOVERY_MAX_PER_HOUR ||
        (recent[0] &&
          now - recent[0].createdAt.getTime() < RECOVERY_COOLDOWN_SEC * 1000)
      ) {
        return false;
      }
      await tx.recoveryCode.updateMany({
        where: { userId: user.id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.recoveryCode.create({
        data: {
          userId: user.id,
          codeHash: this.hash(user.id, code),
          expiresAt: new Date(now + RECOVERY_CODE_TTL_MINUTES * 60_000),
        },
      });
      return true;
    });

    if (created) {
      this.mail.queue(
        {
          to: user.email,
          subject: `Eclesify : votre code de récupération ${code}`,
          text: [
            'Bonjour,',
            '',
            `Votre code pour récupérer votre compte Eclesify est : ${code}`,
            `Il expire dans ${RECOVERY_CODE_TTL_MINUTES} minutes. Ne le partagez avec personne : l’équipe Eclesify ne vous le demandera jamais.`,
            '',
            'Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail : votre compte ne change pas.',
            '',
            'L’équipe Eclesify',
          ].join('\n'),
        },
        'recovery',
      );
      await this.audit.log({
        actorId: user.id,
        action: 'account.recovery_request',
        entityType: 'user',
        entityId: user.id,
      });
    }
    return response;
  }

  /**
   * Vérifie le code e-mail. [consume] : le marque comme utilisé s'il est bon.
   * Un mauvais code compte une tentative (OTP_MAX_ATTEMPTS au plus).
   */
  private async matchCode(userId: string, code: string, consume: boolean) {
    const row = await this.prisma.recoveryCode.findFirst({
      where: { userId, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) return false;
    const maxAttempts = this.config.get('OTP_MAX_ATTEMPTS', { infer: true });
    if (row.attempts >= maxAttempts) return false;
    const ok = timingSafeEqual(
      Buffer.from(row.codeHash, 'hex'),
      Buffer.from(this.hash(userId, code), 'hex'),
    );
    if (!ok) {
      await this.prisma.recoveryCode.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      return false;
    }
    if (consume) {
      const { count } = await this.prisma.recoveryCode.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      return count === 1;
    }
    return true;
  }

  async check(dto: RecoveryCheckDto) {
    const user = await this.activeUser(dto.email);
    if (!user || !(await this.matchCode(user.id, dto.code, false))) {
      throw new UnauthorizedException(INVALID_CODE);
    }
    return { valid: true };
  }

  async verify(dto: RecoveryVerifyDto) {
    const user = await this.activeUser(dto.email);
    if (!user?.email || !(await this.matchCode(user.id, dto.code, false))) {
      throw new UnauthorizedException(INVALID_CODE);
    }
    const { country, phone } = await this.users.resolvePhone(
      dto.country,
      dto.newPhone,
    );
    const owner = await this.prisma.user.findUnique({
      where: { phone },
      select: { id: true },
    });
    if (owner && owner.id !== user.id) {
      throw new ConflictException(
        'Ce numéro est déjà utilisé par un autre compte.',
      );
    }
    if (!(await this.otp.verify(phone, dto.phoneCode))) {
      throw new UnauthorizedException('Code SMS invalide ou expiré.');
    }
    if (!(await this.matchCode(user.id, dto.code, true))) {
      throw new UnauthorizedException(INVALID_CODE);
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { phone, countryId: country.id },
      }),
      // L'ancien téléphone (perdu, peut-être volé) perd sa session
      this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    const deletionCancelled = await this.deletion.cancel(user.id, 'recovery');
    await this.audit.log({
      actorId: user.id,
      action: 'account.recovery',
      entityType: 'user',
      entityId: user.id,
    });
    this.mail.queue(
      {
        to: user.email,
        subject: 'Eclesify : votre numéro a été changé',
        text: [
          'Bonjour,',
          '',
          'Le numéro de téléphone de votre compte Eclesify vient d’être remplacé après une récupération par e-mail.',
          'Si vous n’êtes pas à l’origine de ce changement, contactez le support Eclesify sans attendre.',
          '',
          'L’équipe Eclesify',
        ].join('\n'),
      },
      'recovery_done',
    );
    const tokens = await this.tokens.issue(user.id);
    return deletionCancelled ? { ...tokens, deletionCancelled } : tokens;
  }
}

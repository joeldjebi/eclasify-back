import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { SmsService } from '../sms/sms.service';
import { maskPhone } from '../sms/sms.types';

/** Texte du SMS (sans accent superflu : 1 seul SMS de 160 caractères en GSM-7). */
export function otpMessage(code: string, ttlMinutes: number): string {
  return `Eclesify : votre code est ${code}. Il expire dans ${ttlMinutes} min. Ne le partagez avec personne.`;
}

/** 429 avec le délai d'attente, lu par l'app pour son compte à rebours. */
export class TooManyCodesException extends HttpException {
  constructor(message: string, retryAfterSec: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message,
        retryAfterSec,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Code universel actif (développement et tests uniquement, jamais en production). */
  private get defaultCode(): string | undefined {
    return this.config.get('OTP_DEFAULT_CODE', { infer: true });
  }

  /** Code fixe d'un compte de revue des stores (REVIEW_PHONES), sinon undefined. */
  private reviewCode(phone: string): string | undefined {
    const code = this.config.get('REVIEW_OTP_CODE', { infer: true });
    const phones = this.config.get('REVIEW_PHONES', { infer: true });
    if (!code || !phones) return undefined;
    return phones.split(',').some((p) => p.trim() === phone) ? code : undefined;
  }

  private hash(phone: string, code: string): string {
    return createHmac('sha256', this.config.get('OTP_SECRET', { infer: true }))
      .update(`${phone}:${code}`)
      .digest('hex');
  }

  /**
   * Crée un code et programme son envoi par SMS (sans attendre le fournisseur).
   * Limites par numéro : un code toutes les OTP_RESEND_COOLDOWN_SEC secondes et
   * OTP_MAX_PER_HOUR codes par heure (429 avec `retryAfterSec` sinon).
   * Renvoie le délai avant de pouvoir redemander un code et le nombre de chiffres du code.
   * [purpose] : motif tracé si l'envoi échoue (login, phone_change, deletion…).
   */
  async send(
    phone: string,
    purpose = 'login',
  ): Promise<{ retryAfterSec: number; codeLength: number }> {
    const cooldownSec = this.config.get('OTP_RESEND_COOLDOWN_SEC', {
      infer: true,
    });
    const maxPerHour = this.config.get('OTP_MAX_PER_HOUR', { infer: true });
    const ttl = this.config.get('OTP_TTL_MINUTES', { infer: true });
    const length = this.config.get('OTP_LENGTH', { infer: true });
    // Avec le code universel (développement), on enregistre quand même un code :
    // les limites par numéro s'appliquent pareil qu'en production.
    const review = this.reviewCode(phone);
    const code =
      review ??
      this.defaultCode ??
      randomInt(0, 10 ** length)
        .toString()
        .padStart(length, '0');

    await this.prisma.$transaction(async (tx) => {
      // Un seul calcul à la fois par numéro (deux demandes simultanées ne passent pas toutes les deux)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;
      const now = Date.now();
      const recent = await tx.otpCode.findMany({
        where: { phone, createdAt: { gt: new Date(now - 3_600_000) } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const last = recent.at(-1);
      if (last) {
        const waitMs = last.createdAt.getTime() + cooldownSec * 1000 - now;
        if (waitMs > 0) {
          const sec = Math.ceil(waitMs / 1000);
          throw new TooManyCodesException(
            `Patientez ${sec} s avant de demander un nouveau code.`,
            sec,
          );
        }
      }
      if (recent.length >= maxPerHour) {
        const sec = Math.ceil(
          (recent[0].createdAt.getTime() + 3_600_000 - now) / 1000,
        );
        throw new TooManyCodesException(
          `Trop de codes demandés pour ce numéro. Réessayez dans ${Math.ceil(sec / 60)} min.`,
          sec,
        );
      }

      // Un seul code valide à la fois par numéro
      await tx.otpCode.updateMany({
        where: { phone, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.otpCode.create({
        data: {
          phone,
          codeHash: this.hash(phone, code),
          expiresAt: new Date(now + ttl * 60_000),
        },
      });
    });

    if (review) {
      this.logger.log(
        `Compte de revue des stores : aucun SMS envoyé à ${maskPhone(phone)}`,
      );
    } else if (this.defaultCode) {
      this.logger.warn(
        `OTP universel actif : aucun SMS envoyé à ${maskPhone(phone)}`,
      );
    } else {
      this.sms.queue(phone, otpMessage(code, ttl), purpose);
    }
    return { retryAfterSec: cooldownSec, codeLength: length };
  }

  /** Vérifie le code ; le consomme s'il est bon. */
  async verify(phone: string, code: string): Promise<boolean> {
    // Un compte de revue suit le chemin normal (son code fixe est enregistré haché par send).
    if (this.defaultCode && !this.reviewCode(phone)) {
      return code === this.defaultCode;
    }

    const otp = await this.prisma.otpCode.findFirst({
      where: { phone, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp) return false;

    const maxAttempts = this.config.get('OTP_MAX_ATTEMPTS', { infer: true });
    if (otp.attempts >= maxAttempts) return false;

    const expected = Buffer.from(otp.codeHash, 'hex');
    const actual = Buffer.from(this.hash(phone, code), 'hex');
    const ok = timingSafeEqual(expected, actual);

    await this.prisma.otpCode.update({
      where: { id: otp.id },
      data: ok ? { consumedAt: new Date() } : { attempts: { increment: 1 } },
    });
    return ok;
  }
}

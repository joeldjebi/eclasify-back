import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Env } from '../config/env.validation';
import { PrismaService } from '../prisma/prisma.service';
import { SmsService } from './sms/sms.service';

const OTP_LENGTH = 4;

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

  private hash(phone: string, code: string): string {
    return createHmac('sha256', this.config.get('OTP_SECRET', { infer: true }))
      .update(`${phone}:${code}`)
      .digest('hex');
  }

  async send(phone: string): Promise<void> {
    if (this.defaultCode) {
      this.logger.warn(`OTP universel actif : aucun SMS envoyé à ${phone}`);
      return;
    }

    const code = randomInt(0, 10 ** OTP_LENGTH)
      .toString()
      .padStart(OTP_LENGTH, '0');
    const ttl = this.config.get('OTP_TTL_MINUTES', { infer: true });

    // Un seul code valide à la fois par numéro
    await this.prisma.otpCode.updateMany({
      where: { phone, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    await this.prisma.otpCode.create({
      data: {
        phone,
        codeHash: this.hash(phone, code),
        expiresAt: new Date(Date.now() + ttl * 60_000),
      },
    });
    await this.sms.send(phone, `Votre code Eclesify : ${code}`);
  }

  /** Vérifie le code ; le consomme s'il est bon. */
  async verify(phone: string, code: string): Promise<boolean> {
    if (this.defaultCode) {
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

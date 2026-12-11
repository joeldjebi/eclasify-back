import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { OtpService } from './otp.service';
import { verifyPassword } from './password';
import { toE164 } from './phone';
import { TokenService } from './token.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
  ) {}

  /** Valide le pays (actif) et le format du numéro. */
  private async resolvePhone(dto: RequestOtpDto) {
    const country = await this.prisma.country.findUnique({
      where: { iso2: dto.country.toUpperCase() },
    });
    if (!country || !country.isActive) {
      throw new BadRequestException("Ce pays n'est pas disponible.");
    }
    const phone = toE164(dto.phone, country);
    if (!phone) {
      throw new BadRequestException(
        `Numéro invalide : ${country.phoneLength} chiffres attendus pour ${country.name}.`,
      );
    }
    return { country, phone };
  }

  async requestOtp(dto: RequestOtpDto) {
    const { phone } = await this.resolvePhone(dto);
    await this.otp.send(phone);
    return { phone, message: 'Code envoyé par SMS.' };
  }

  /** Connexion mobile : crée le compte du fidèle à la première connexion. */
  async verifyOtp(dto: VerifyOtpDto) {
    const { country, phone } = await this.resolvePhone(dto);
    if (!(await this.otp.verify(phone, dto.code))) {
      throw new UnauthorizedException('Code invalide ou expiré.');
    }

    const user = await this.prisma.user.upsert({
      where: { phone },
      update: {},
      create: { phone, countryId: country.id },
    });
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException('Ce compte est suspendu.');
    }
    return this.tokens.issue(user.id);
  }

  /** Connexion back-office et console Super Admin. */
  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });
    const valid =
      user?.passwordHash &&
      (await verifyPassword(dto.password, user.passwordHash));
    if (!user || !valid) {
      throw new UnauthorizedException('E-mail ou mot de passe incorrect.');
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException('Ce compte est suspendu.');
    }
    return this.tokens.issue(user.id);
  }

  async me(userId: string) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        email: true,
        firstName: true,
        lastName: true,
        avatarUrl: true,
        isSuperAdmin: true,
        country: { select: { iso2: true, name: true, currencyCode: true } },
        branchRoles: {
          select: {
            role: true,
            branch: {
              select: {
                id: true,
                name: true,
                organization: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
  }
}

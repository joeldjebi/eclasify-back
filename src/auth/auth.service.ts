import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { presentUserAvatar, userAvatarSelect } from '../users/user-avatar';
import { LoginDto } from './dto/login.dto';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { OtpService } from './otp.service';
import { UsersService } from '../users/users.service';
import { RegisterDto } from './dto/register.dto';
import { hashPassword, verifyPassword } from './password';
import { TokenService } from './token.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly storage: StorageService,
  ) {}

  async requestOtp(dto: RequestOtpDto) {
    const { phone } = await this.users.resolvePhone(dto.country, dto.phone);
    await this.otp.send(phone);
    return { phone, message: 'Code envoyé par SMS.' };
  }

  /** Connexion mobile : crée le compte du fidèle à la première connexion. */
  async verifyOtp(dto: VerifyOtpDto) {
    const { country, phone } = await this.users.resolvePhone(
      dto.country,
      dto.phone,
    );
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

  /** Création d'un compte back-office par e-mail (pasteur, responsable d'église). */
  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Un compte existe déjà avec cet e-mail.');
    }
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(dto.password),
        firstName: dto.firstName,
        lastName: dto.lastName,
      },
    });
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
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        email: true,
        firstName: true,
        lastName: true,
        preacherTitle: true,
        bio: true,
        ...userAvatarSelect,
        isSuperAdmin: true,
        passwordHash: true,
        country: { select: { iso2: true, name: true, currencyCode: true } },
        branchRoles: {
          select: {
            role: true,
            branch: {
              select: {
                id: true,
                name: true,
                parentId: true,
                organization: {
                  select: {
                    id: true,
                    name: true,
                    acronym: true,
                    verificationStatus: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    const { passwordHash, ...rest } = await presentUserAvatar(
      this.storage,
      user,
    );
    return { ...rest, hasPassword: passwordHash !== null };
  }
}

import { localizeName } from '../common/i18n/reference-data';
import { currentLanguage } from '../common/i18n/request-language';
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
import { isBackofficeAccount } from './jwt-auth.guard';
import { TokenService } from './token.service';
import { AccountDeletionService } from './account-deletion.service';
import { EmailAuthService } from './email-auth.service';

/** Version en vigueur des CGU et de la politique de confidentialité (enregistrée avec l'acceptation). */
export const TERMS_VERSION = '2026-12';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly storage: StorageService,
    private readonly deletion: AccountDeletionService,
    private readonly emailAuth: EmailAuthService,
  ) {}

  /**
   * Réponse identique que le numéro ait un compte ou non, et que l'envoi réussisse ou non
   * (le SMS part en arrière-plan). `retryAfterSec` : délai avant de pouvoir redemander un code ; `codeLength` : 4 ou 6 chiffres.
   */
  async requestOtp(dto: RequestOtpDto) {
    const { phone } = await this.users.resolvePhone(dto.country, dto.phone);
    const { retryAfterSec, codeLength } = await this.otp.send(phone, 'login');
    return {
      phone,
      message: 'Code envoyé par SMS.',
      retryAfterSec,
      codeLength,
    };
  }

  /** Ouvre une session ; annule une suppression programmée (signalé par `deletionCancelled`). */
  private async openSession(userId: string, via: string) {
    const deletionCancelled = await this.deletion.cancel(userId, via);
    const tokens = await this.tokens.issue(userId);
    return deletionCancelled ? { ...tokens, deletionCancelled } : tokens;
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

    const accepted = dto.acceptTerms === true;
    const terms = accepted
      ? { termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION }
      : {};
    let user = await this.prisma.user.upsert({
      where: { phone },
      update: {},
      create: { phone, countryId: country.id, ...terms },
    });
    // Compte existant sans acceptation enregistrée : on l'enregistre si la case a été cochée
    if (accepted && !user.termsAcceptedAt) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: terms,
      });
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException('Ce compte est suspendu.');
    }
    return this.openSession(user.id, 'otp');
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
    // Inscription non terminée tant que l'adresse n'est pas vérifiée (lien envoyé par e-mail)
    await this.emailAuth.sendVerification({ ...user, email });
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
    return this.openSession(user.id, 'password');
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        contactPhone: true,
        email: true,
        emailVerifiedAt: true,
        firstName: true,
        lastName: true,
        preacherTitle: true,
        bio: true,
        // Langue choisie par le fidèle (fr, en) ; null = celle de l'appareil
        locale: true,
        ...userAvatarSelect,
        isSuperAdmin: true,
        passwordHash: true,
        // Suppression programmée (null sinon) : la reconnexion l'annule
        deletionScheduledAt: true,
        country: {
          select: { iso2: true, name: true, nameEn: true, currencyCode: true },
        },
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
    const { passwordHash, emailVerifiedAt, ...rest } = await presentUserAvatar(
      this.storage,
      user,
    );
    return {
      ...rest,
      // Nom du pays dans la langue de la requête
      country: rest.country
        ? localizeName(rest.country, currentLanguage())
        : null,
      hasPassword: passwordHash !== null,
      emailVerified: emailVerifiedAt !== null,
      // Inscription non terminée : back-office inaccessible tant que l'adresse n'est pas vérifiée
      emailVerificationRequired:
        emailVerifiedAt === null &&
        isBackofficeAccount({
          email: rest.email,
          passwordHash,
          phone: rest.phone,
        }),
    };
  }
}

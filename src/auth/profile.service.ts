import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { ChangePasswordDto, UpdateProfileDto } from './dto/profile.dto';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { OtpService } from './otp.service';
import { hashPassword, verifyPassword } from './password';
import { EmailAuthService } from './email-auth.service';
import { isBackofficeAccount } from './jwt-auth.guard';
import { TokenService } from './token.service';

/** Gestion de son propre compte : identité, e-mail, mot de passe, téléphone. */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly emailAuth: EmailAuthService,
  ) {}

  async update(userId: string, dto: UpdateProfileDto) {
    const email = dto.email?.trim().toLowerCase();
    const before = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        email: true,
        passwordHash: true,
        phone: true,
        country: { select: { iso2: true } },
      },
    });
    // Numéro de contact : jamais écrit dans `phone` (identifiant de connexion de l'app, vérifié par SMS)
    let contactPhone: string | null | undefined;
    if (dto.contactPhone === null) {
      contactPhone = null;
    } else if (dto.contactPhone !== undefined) {
      const iso2 = dto.contactCountry ?? before.country?.iso2;
      if (!iso2) {
        throw new BadRequestException('Choisissez le pays de votre numéro.');
      }
      contactPhone = (await this.users.resolvePhone(iso2, dto.contactPhone))
        .phone;
    }
    if (email) {
      const owner = await this.prisma.user.findUnique({ where: { email } });
      if (owner && owner.id !== userId) {
        throw new ConflictException('Cette adresse e-mail est déjà utilisée.');
      }
    }
    // Nouvelle adresse : le compte repasse en « non vérifié » jusqu'au clic sur le nouveau lien
    const emailChanged = Boolean(email) && email !== before.email;
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        firstName: dto.firstName?.trim(),
        lastName: dto.lastName?.trim(),
        email,
        contactPhone,
        ...(emailChanged ? { emailVerifiedAt: null } : {}),
        preacherTitle: dto.preacherTitle,
        bio: dto.bio,
        locale: dto.locale,
      },
    });
    if (emailChanged && user.email) {
      if (isBackofficeAccount(user)) {
        await this.emailAuth.sendVerification({ ...user, email: user.email });
      }
    }
    await this.audit.log({
      actorId: userId,
      action: 'profile.update',
      entityType: 'user',
      entityId: userId,
      data: {
        fields: Object.keys(dto).filter((k) => k !== 'contactCountry'),
      },
    });
  }

  /** Définit ou change le mot de passe ; les autres sessions sont fermées. */
  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (!user.email) {
      throw new BadRequestException(
        'Ajoutez d’abord une adresse e-mail : elle sert d’identifiant avec le mot de passe.',
      );
    }
    if (user.passwordHash) {
      const ok =
        dto.currentPassword !== undefined &&
        (await verifyPassword(dto.currentPassword, user.passwordHash));
      if (!ok)
        throw new UnauthorizedException('Mot de passe actuel incorrect.');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { passwordHash: await hashPassword(dto.newPassword) },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.log({
      actorId: userId,
      action: 'profile.password',
      entityType: 'user',
      entityId: userId,
    });
    this.emailAuth.notifyPasswordChanged(user);
    // Nouvelle session pour l'appareil courant
    return this.tokens.issue(userId);
  }

  /** Envoie un code au nouveau numéro. */
  async requestPhoneChange(userId: string, dto: RequestOtpDto) {
    const { phone } = await this.users.resolvePhone(dto.country, dto.phone);
    await this.assertPhoneFree(userId, phone);
    // Un numéro ne doit pas contourner la vérification de l'adresse e-mail
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        email: true,
        passwordHash: true,
        phone: true,
        emailVerifiedAt: true,
      },
    });
    if (isBackofficeAccount(me) && !me.emailVerifiedAt) {
      throw new ForbiddenException(
        'Vérifiez d’abord votre adresse e-mail : un lien vous a été envoyé.',
      );
    }
    const { retryAfterSec, codeLength } = await this.otp.send(
      phone,
      'phone_change',
    );
    return { phone, retryAfterSec, codeLength };
  }

  /** Enregistre le nouveau numéro une fois le code confirmé. */
  async confirmPhoneChange(userId: string, dto: VerifyOtpDto) {
    const { country, phone } = await this.users.resolvePhone(
      dto.country,
      dto.phone,
    );
    await this.assertPhoneFree(userId, phone);
    if (!(await this.otp.verify(phone, dto.code))) {
      throw new UnauthorizedException('Code invalide ou expiré.');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { phone, countryId: country.id },
    });
    await this.audit.log({
      actorId: userId,
      action: 'profile.phone',
      entityType: 'user',
      entityId: userId,
    });
    return { phone };
  }

  private async assertPhoneFree(userId: string, phone: string) {
    const owner = await this.prisma.user.findUnique({ where: { phone } });
    if (owner && owner.id !== userId) {
      throw new ConflictException(
        'Ce numéro est déjà utilisé par un autre compte.',
      );
    }
  }
}

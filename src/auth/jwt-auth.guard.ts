import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthenticatedRequest } from '../common/decorators/current-user.decorator';
import { ALLOW_UNVERIFIED_KEY } from '../common/decorators/allow-unverified.decorator';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import { IS_SUPER_ADMIN_KEY } from '../common/decorators/super-admin.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { AccessTokenPayload } from './token.service';

const EMAIL_NOT_VERIFIED_MESSAGE =
  'Vérifiez votre adresse e-mail pour continuer : un lien vous a été envoyé.';

/** Compte créé par e-mail et mot de passe (back-office, Super Admin) : pas un fidèle (OTP, téléphone). */
export function isBackofficeAccount(user: {
  email: string | null;
  passwordHash: string | null;
  phone: string | null;
}): boolean {
  return Boolean(user.email && user.passwordHash && !user.phone);
}

// Garde globale : toute route exige un jeton valide, sauf @Public().
// @SuperAdmin() réserve en plus la route au Super Admin.
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Temps réel (Socket.IO) : connexion libre, le jeton facultatif est lu par la passerelle
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];

    // Route publique : l'utilisateur est reconnu s'il envoie un jeton valide, sans obligation
    if (isPublic) {
      if (scheme === 'Bearer' && token) {
        const user = await this.resolveUser(token).catch(() => null);
        if (user) request.user = user;
      }
      return true;
    }

    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Authentification requise.');
    }
    const user = await this.resolveUser(token);
    request.user = user;

    if (
      this.reflector.getAllAndOverride<boolean>(IS_SUPER_ADMIN_KEY, targets) &&
      !user.isSuperAdmin
    ) {
      throw new ForbiddenException('Réservé au Super Admin.');
    }
    // Inscription non terminée : l'adresse e-mail doit d'abord être vérifiée
    if (
      user.emailUnverified &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_UNVERIFIED_KEY, targets)
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'EMAIL_NOT_VERIFIED',
        message: EMAIL_NOT_VERIFIED_MESSAGE,
      });
    }
    return true;
  }

  private async resolveUser(token: string) {
    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Jeton invalide ou expiré.');
    }

    // Relu en base à chaque requête : une suspension prend effet immédiatement
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        isSuperAdmin: true,
        status: true,
        locale: true,
        email: true,
        emailVerifiedAt: true,
        passwordHash: true,
        phone: true,
      },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Compte indisponible.');
    }
    return {
      id: user.id,
      isSuperAdmin: user.isSuperAdmin,
      locale: user.locale,
      // Compte du back-office (e-mail + mot de passe, sans téléphone) : les fidèles (OTP) ne sont pas concernés
      emailUnverified: isBackofficeAccount(user) && !user.emailVerifiedAt,
    };
  }
}

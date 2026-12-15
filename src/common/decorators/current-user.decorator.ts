import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

export interface AuthUser {
  id: string;
  isSuperAdmin: boolean;
  /** Langue choisie par le fidèle (fr, en), null = celle de l'appareil */
  locale?: string | null;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

/** Utilisateur connecté, injecté par le JwtAuthGuard. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser | undefined =>
    ctx.switchToHttp().getRequest<AuthenticatedRequest>().user,
);

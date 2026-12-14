import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Limiteur global, sauf pour les appels internes du site web (Next.js) :
 * ses pages publiques sont calculées sur le serveur et appellent l'API en direct
 * depuis 127.0.0.1, sans passer par Apache. Toutes partageraient sinon la même
 * limite par IP. Le trafic venant d'Internet passe par Apache, qui ajoute
 * toujours X-Forwarded-For : il reste donc limité normalement.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    // Temps réel (Socket.IO) : pas de limite par requête HTTP
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    const socketIp = req.socket?.remoteAddress ?? '';
    if (LOOPBACK.has(socketIp) && !req.headers['x-forwarded-for']) return true;
    return super.shouldSkip(context);
  }
}

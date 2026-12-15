import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { AccessTokenPayload } from '../auth/token.service';

/** Origines web autorisées : les mêmes que l'API (CORS_ORIGINS), lues au moment de la connexion. */
function corsOrigin(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) {
  // Applications mobiles et clients serveur : pas d'en-tête Origin
  if (!origin) return callback(null, true);
  const allowed = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  callback(null, allowed.includes('*') || allowed.includes(origin));
}

export const REALTIME_EVENTS = {
  scheduled: 'live.scheduled',
  started: 'live.started',
  updated: 'live.updated',
  ended: 'live.ended',
} as const;

/**
 * Temps réel (Socket.IO), namespace « /realtime », chemin /socket.io.
 * Connexion libre ; un jeton d'accès facultatif (handshake.auth.token) identifie le fidèle.
 * Les événements des lives sont diffusés à tous : chaque client filtre selon ses églises suivies.
 */
@WebSocketGateway({
  namespace: '/realtime',
  cors: { origin: corsOrigin, credentials: false },
})
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server?: Namespace;

  constructor(private readonly jwt: JwtService) {}

  async handleConnection(client: Socket) {
    const auth = client.handshake.auth as { token?: unknown } | undefined;
    const token = typeof auth?.token === 'string' ? auth.token : undefined;
    if (!token) return;
    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      (client.data as { userId?: string }).userId = payload.sub;
      await client.join(`user:${payload.sub}`);
    } catch {
      // Jeton expiré ou invalide : la connexion reste anonyme
    }
  }

  @SubscribeMessage('ping')
  ping() {
    return { event: 'pong', data: { at: new Date().toISOString() } };
  }

  /** Envoie un événement aux appareils connectés d'un utilisateur (jamais d'échec côté appelant). */
  emitToUser(userId: string, event: string, payload: unknown) {
    try {
      this.server?.to(`user:${userId}`).emit(event, payload);
    } catch (error) {
      this.logger.warn(`Envoi ${event} impossible : ${String(error)}`);
    }
  }

  /** Diffuse un événement à tous les clients connectés (sans jamais faire échouer l'appelant). */
  broadcast(event: string, payload: unknown) {
    try {
      this.server?.emit(event, payload);
    } catch (error) {
      this.logger.warn(`Diffusion ${event} impossible : ${String(error)}`);
    }
  }
}

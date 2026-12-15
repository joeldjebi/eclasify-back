import { Injectable } from '@nestjs/common';
import { RealtimeGateway } from '../lives/realtime.gateway';
import { PRAYER_EVENTS } from './prayer-rules';

/** Notifications temps réel des prières : jamais de contenu, seulement des identifiants. */
@Injectable()
export class PrayerNotifier {
  constructor(private readonly realtime: RealtimeGateway) {}

  requestReceived(
    readerIds: string[],
    p: { requestId: string; organizationId: string; organizationName: string },
  ) {
    for (const id of readerIds)
      this.realtime.emitToUser(id, PRAYER_EVENTS.requestReceived, p);
  }

  requestPrayed(
    userId: string,
    p: { requestId: string; organizationId: string; organizationName: string },
  ) {
    this.realtime.emitToUser(userId, PRAYER_EVENTS.requestPrayed, p);
  }

  wallPending(
    adminIds: string[],
    p: { postId: string; organizationId: string; organizationName: string },
  ) {
    for (const id of adminIds)
      this.realtime.emitToUser(id, PRAYER_EVENTS.wallPending, p);
  }

  wallPrayed(userId: string, p: { postId: string; prayCount: number }) {
    this.realtime.emitToUser(userId, PRAYER_EVENTS.wallPrayed, p);
  }
}

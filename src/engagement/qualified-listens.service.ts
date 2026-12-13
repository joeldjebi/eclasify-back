import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isQualifiedListen } from './engagement-rules';
import { utcDay, VisitorHasher } from './visitor-hasher';

export type ListenerIdentity = {
  /** Fidèle connecté (prioritaire) */
  userId?: string | null;
  /** Identifiant d'appareil de l'app (fidèle anonyme) */
  deviceId?: string | null;
  /** Adresse IP, en dernier recours (jamais stockée en clair) */
  ip?: string | null;
};

export type QualifyResult = {
  /** L'écoute atteint le seuil (≥ 25 % ou ≥ 10 min) */
  qualified: boolean;
  /** Une nouvelle écoute qualifiée a été enregistrée (false : déjà comptée aujourd'hui) */
  counted: boolean;
};

/**
 * Écoutes qualifiées : une par auditeur (compte, sinon appareil, sinon IP),
 * par enseignement et par jour. Les écoutes de l'équipe de l'église sont enregistrées
 * mais exclues au moment du calcul des classements et statistiques.
 */
@Injectable()
export class QualifiedListensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: VisitorHasher,
  ) {}

  /** Clé de dédoublonnage de l'auditeur, ou null s'il est impossible à identifier. */
  listenerKey(who: ListenerIdentity): string | null {
    if (who.userId) return `u:${who.userId}`;
    if (who.deviceId) return `d:${this.hasher.hash('device', who.deviceId)}`;
    if (who.ip) return `i:${this.hasher.hash('ip', who.ip)}`;
    return null;
  }

  /**
   * Enregistre l'écoute si elle est qualifiée. La durée de référence est celle du média
   * (connue du serveur) ; la position est bornée à cette durée.
   */
  async record(
    teachingId: string,
    who: ListenerIdentity,
    positionSec: number,
    mediaDurationSec: number | null | undefined,
  ): Promise<QualifyResult> {
    const position = mediaDurationSec
      ? Math.min(positionSec, mediaDurationSec)
      : positionSec;
    if (!isQualifiedListen(position, mediaDurationSec)) {
      return { qualified: false, counted: false };
    }
    const listenerKey = this.listenerKey(who);
    if (!listenerKey) return { qualified: true, counted: false };
    const { count } = await this.prisma.qualifiedListen.createMany({
      data: [
        {
          teachingId,
          userId: who.userId ?? null,
          listenerKey,
          day: utcDay(),
          positionSec: position,
        },
      ],
      skipDuplicates: true,
    });
    return { qualified: true, counted: count > 0 };
  }
}

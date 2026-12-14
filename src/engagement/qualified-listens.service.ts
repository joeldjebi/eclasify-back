import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isQualifiedListen } from './engagement-rules';
import { notStaffOf } from './staff-sql';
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

  /**
   * Nombre d'écoutes affiché sur chaque enseignement (« 1,2 k écoutes ») : total, depuis
   * toujours, des écoutes QUALIFIÉES, avec les mêmes règles anti-triche que les classements :
   * - une écoute n'est comptée qu'à partir de 25 % de la durée (ou 10 min) ;
   * - une seule par auditeur (compte, sinon appareil, sinon IP) par enseignement et par jour ;
   * - les écoutes de l'équipe (tout rôle de branche) de l'église qui publie sont exclues.
   * Les écoutes brutes (table `listens`) ne comptent pas.
   *
   * Une seule requête groupée pour tous les enseignements de la page (pas de N+1) ; elle
   * s'appuie sur l'index unique (teaching_id, listener_key, day). Pas de cache : le compteur
   * reste exact juste après une écoute. Les enseignements sans écoute sont absents (→ 0).
   */
  async countByTeaching(teachingIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(teachingIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT ql.teaching_id::text AS id, COUNT(*)::int AS n
      FROM qualified_listens ql
      JOIN teachings t ON t.id = ql.teaching_id
      JOIN branches tb ON tb.id = t.branch_id
      WHERE ql.teaching_id = ANY(${ids}::uuid[])
        AND ${notStaffOf(Prisma.raw('ql.user_id'), Prisma.raw('tb.organization_id'))}
      GROUP BY ql.teaching_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }
}

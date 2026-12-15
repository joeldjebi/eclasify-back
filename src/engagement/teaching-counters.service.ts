import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ListenerIdentity,
  QualifiedListensService,
} from './qualified-listens.service';
import { notStaffOf } from './staff-sql';

export type DownloadResult = {
  /** Un nouveau téléchargement a été compté (false : cette personne l'avait déjà téléchargé) */
  counted: boolean;
  /** Téléchargements affichés sur l'enseignement après cet enregistrement */
  downloadCount: number;
};

/**
 * Compteurs publics affichés sous le lecteur (« partages », « téléchargements »).
 *
 * - `shareCount` : nombre TOTAL de liens de partage créés pour l'enseignement (signal social
 *   visible dès le geste « Partager »), hors partages de l'équipe de l'église qui publie.
 *   Les classements, eux, continuent de compter les partages OUVERTS par quelqu'un d'autre.
 * - `downloadCount` : nombre de PERSONNES ayant téléchargé l'enseignement hors ligne avec succès
 *   (une fois par compte, sinon par appareil, sinon par adresse IP), hors équipe de l'église.
 *
 * Une requête groupée par compteur pour toute la page (pas de N+1) ; les enseignements absents
 * du résultat valent 0.
 */
@Injectable()
export class TeachingCountersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly listens: QualifiedListensService,
  ) {}

  async shareCountByTeaching(
    teachingIds: string[],
  ): Promise<Map<string, number>> {
    const ids = [...new Set(teachingIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT s.teaching_id::text AS id, COUNT(*)::int AS n
      FROM shares s
      JOIN teachings t ON t.id = s.teaching_id
      JOIN branches tb ON tb.id = t.branch_id
      WHERE s.teaching_id = ANY(${ids}::uuid[])
        AND ${notStaffOf(Prisma.raw('s.user_id'), Prisma.raw('tb.organization_id'))}
      GROUP BY s.teaching_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  /** Liens de partage créés par série (même règle que pour un enseignement : hors équipe). */
  async shareCountBySeries(seriesIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(seriesIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT s.series_id::text AS id, COUNT(*)::int AS n
      FROM shares s
      JOIN series se ON se.id = s.series_id
      JOIN branches sb ON sb.id = se.branch_id
      WHERE s.series_id = ANY(${ids}::uuid[])
        AND ${notStaffOf(Prisma.raw('s.user_id'), Prisma.raw('sb.organization_id'))}
      GROUP BY s.series_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  async downloadCountByTeaching(
    teachingIds: string[],
  ): Promise<Map<string, number>> {
    const ids = [...new Set(teachingIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT d.teaching_id::text AS id, COUNT(*)::int AS n
      FROM teaching_downloads d
      JOIN teachings t ON t.id = d.teaching_id
      JOIN branches tb ON tb.id = t.branch_id
      WHERE d.teaching_id = ANY(${ids}::uuid[])
        AND ${notStaffOf(Prisma.raw('d.user_id'), Prisma.raw('tb.organization_id'))}
      GROUP BY d.teaching_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  /**
   * « Ce message m'a aidé » : fidèles ayant réagi (une réaction par personne), hors équipe de
   * l'église qui publie.
   */
  async helpedCountByTeaching(
    teachingIds: string[],
  ): Promise<Map<string, number>> {
    const ids = [...new Set(teachingIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; n: number }[]>`
      SELECT i.teaching_id::text AS id, COUNT(*)::int AS n
      FROM teaching_impacts i
      JOIN teachings t ON t.id = i.teaching_id
      JOIN branches tb ON tb.id = t.branch_id
      WHERE i.teaching_id = ANY(${ids}::uuid[])
        AND ${notStaffOf(Prisma.raw('i.user_id'), Prisma.raw('tb.organization_id'))}
      GROUP BY i.teaching_id`;
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  /**
   * Enregistre un téléchargement réussi (l'enseignement doit être visible : à vérifier avant).
   * Dédoublonné par personne (index unique teaching_id + downloader_key) ; l'équipe est
   * enregistrée mais exclue du compteur.
   */
  async recordDownload(
    teachingId: string,
    who: ListenerIdentity,
  ): Promise<DownloadResult> {
    const downloaderKey = this.listens.listenerKey(who);
    let counted = false;
    if (downloaderKey) {
      const { count } = await this.prisma.teachingDownload.createMany({
        data: [{ teachingId, userId: who.userId ?? null, downloaderKey }],
        skipDuplicates: true,
      });
      counted = count > 0;
    }
    const counts = await this.downloadCountByTeaching([teachingId]);
    return { counted, downloadCount: counts.get(teachingId) ?? 0 };
  }
}

import {
  HlsStatus,
  MediaKind,
  MediaStatus,
  PrismaClient,
} from '../../generated/prisma/client';

export interface HlsBackfillReport {
  converted: number;
  failed: number;
}

/**
 * Rattrapage : convertit en HLS, un média à la fois, les audios et vidéos prêts qui ne le sont
 * pas encore (hlsStatus vide, ou interrompu en PENDING / PROCESSING). Les plus récents d'abord
 * (ce sont les plus écoutés). Reprenable : l'état est dans la base, donc après une interruption
 * le prochain lancement repart des médias restants. Les échecs (FAILED) ne sont retentés que
 * sur demande (`retryFailed`), pour ne pas boucler sur un fichier illisible.
 *
 * `convert` fait la conversion d'un média (file d'attente et verrou compris) et se résout à sa fin.
 */
export async function backfillHls(
  prisma: PrismaClient,
  convert: (mediaId: string) => Promise<void>,
  log: (message: string) => void = () => undefined,
  options: {
    retryFailed?: boolean;
    mediaIds?: string[];
    limit?: number;
    /** Arrêt demandé (ex. SIGINT) : la conversion en cours se termine, puis on s'arrête */
    shouldStop?: () => boolean;
  } = {},
): Promise<HlsBackfillReport> {
  const report: HlsBackfillReport = { converted: 0, failed: 0 };
  const seen: string[] = [];
  const todo = [
    { hlsStatus: null },
    { hlsStatus: { in: [HlsStatus.PENDING, HlsStatus.PROCESSING] } },
    ...(options.retryFailed ? [{ hlsStatus: HlsStatus.FAILED }] : []),
  ];
  while (
    !options.shouldStop?.() &&
    (!options.limit || seen.length < options.limit)
  ) {
    const media = await prisma.mediaFile.findFirst({
      where: {
        kind: { in: [MediaKind.AUDIO, MediaKind.VIDEO] },
        status: MediaStatus.READY,
        forTestimony: false, // les témoignages restent en MP4 / m4a
        forDubbing: false, // enregistrements de doublage : jamais de HLS
        OR: todo,
        id: {
          notIn: seen,
          ...(options.mediaIds ? { in: options.mediaIds } : {}),
        },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, kind: true, durationSec: true },
    });
    if (!media) break;
    seen.push(media.id);
    // « Optimisation en cours » dans le back-office dès que le média est pris en charge
    await prisma.mediaFile.update({
      where: { id: media.id },
      data: { hlsStatus: HlsStatus.PENDING, hlsError: null },
    });
    log(
      `Conversion de ${media.id} (${media.kind}, ${Math.round((media.durationSec ?? 0) / 60)} min)…`,
    );
    await convert(media.id);
    const after = await prisma.mediaFile.findUnique({
      where: { id: media.id },
      select: { hlsStatus: true, hlsError: true },
    });
    if (after?.hlsStatus === HlsStatus.READY) {
      report.converted += 1;
      log(`  ${media.id} : HLS prêt.`);
    } else {
      report.failed += 1;
      log(`  ${media.id} : échec (${after?.hlsError ?? 'inconnu'}).`);
    }
  }
  return report;
}

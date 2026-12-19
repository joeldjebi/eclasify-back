import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

/** Supprime des enregistrements de doublage (lignes MediaFile et fichiers du stockage). */
export async function deleteDubSourceMedia(
  prisma: PrismaService,
  storage: StorageService,
  ids: string[],
) {
  if (ids.length === 0) return;
  const rows = await prisma.mediaFile.findMany({
    where: { id: { in: ids }, forDubbing: true },
    select: { id: true, originalPath: true, streamPath: true },
  });
  await prisma.mediaFile.deleteMany({
    where: { id: { in: rows.map((r) => r.id) } },
  });
  for (const row of rows) {
    for (const key of [row.originalPath, row.streamPath]) {
      if (key) await storage.delete(key).catch(() => undefined);
    }
  }
}

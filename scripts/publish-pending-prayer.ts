/**
 * Rattrapage : publie les demandes du mur de prière et les témoignages d'exaucement restés « en
 * attente » alors que le fidèle avait donné son accord, s'ils respectent la règle actuelle de
 * publication automatique : le pays l'autorise (wallAutoPublish / testimonyAutoPublish) et le
 * texte passe les filtres (lien, e-mail, téléphone, mots interdits). Ce qui ne passe pas reste
 * en attente de l'église ou du Super Admin. Peut être relancé sans risque.
 *
 * Usage (dans le dossier de l'API) :
 *   npm run prayer:publish-pending            → aperçu, rien n'est modifié
 *   npm run prayer:publish-pending -- --apply → publie
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { canAutoPublish } from '../src/common/utils/auto-moderation';
import {
  PrayerWallStatus,
  PrismaClient,
  TestimonyStatus,
} from '../src/generated/prisma/client';

const apply = process.argv.includes('--apply');
const ACTION = 'prayer.publish_pending_backfill';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL manquant dans le .env.');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
  });
  try {
    const now = new Date();

    // ── Mur de prière : la publication existe seulement si le fidèle l'a demandée ──
    const posts = await prisma.prayerWallPost.findMany({
      where: { status: PrayerWallStatus.PENDING, isHidden: false },
      select: {
        id: true,
        text: true,
        request: { select: { country: { select: { wallAutoPublish: true } } } },
        organization: {
          select: { country: { select: { wallAutoPublish: true } } },
        },
        user: { select: { country: { select: { wallAutoPublish: true } } } },
      },
    });
    const wallIds = posts
      .filter((p) =>
        canAutoPublish(
          (p.user.country ?? p.request?.country ?? p.organization?.country)
            ?.wallAutoPublish,
          p.text,
        ),
      )
      .map((p) => p.id);

    // ── Témoignages publics (accord du fidèle) ──
    const testimonies = await prisma.prayerTestimony.findMany({
      where: {
        status: TestimonyStatus.PENDING,
        publicConsent: true,
        isHidden: false,
      },
      select: {
        id: true,
        text: true,
        city: true,
        request: {
          select: { country: { select: { testimonyAutoPublish: true } } },
        },
        user: {
          select: { country: { select: { testimonyAutoPublish: true } } },
        },
      },
    });
    const testimonyIds = testimonies
      .filter((t) =>
        canAutoPublish(
          (t.request?.country ?? t.user.country)?.testimonyAutoPublish,
          t.text,
          t.city,
        ),
      )
      .map((t) => t.id);

    console.log(
      `Mur de prière : ${wallIds.length} à publier sur ${posts.length} en attente.`,
    );
    console.log(
      `Témoignages : ${testimonyIds.length} à publier sur ${testimonies.length} en attente avec accord.`,
    );
    if (!apply) {
      console.log('Aperçu seulement. Relancez avec --apply pour publier.');
      return;
    }

    await prisma.$transaction(async (tx) => {
      // Le statut est revérifié : rien de ce qu'une église ou le SA a traité entre-temps ne change
      const wall = await tx.prayerWallPost.updateMany({
        where: { id: { in: wallIds }, status: PrayerWallStatus.PENDING },
        data: { status: PrayerWallStatus.APPROVED, moderatedAt: now },
      });
      const tm = await tx.prayerTestimony.updateMany({
        where: { id: { in: testimonyIds }, status: TestimonyStatus.PENDING },
        data: { status: TestimonyStatus.APPROVED, moderatedAt: now },
      });
      await tx.auditLog.create({
        data: {
          action: ACTION,
          entityType: 'prayer',
          data: {
            wallPosts: wallIds,
            testimonies: testimonyIds,
            counts: { wallPosts: wall.count, testimonies: tm.count },
          },
        },
      });
      console.log(
        `Publié : ${wall.count} demande(s) sur le mur, ${tm.count} témoignage(s).`,
      );
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

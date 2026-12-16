/**
 * Met à jour l'e-mail et le mot de passe du compte Super Admin à partir du .env
 * (SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD), réactive le compte et ferme ses sessions.
 * Crée le compte s'il n'existe pas encore.
 *
 * Usage (dans le dossier de l'API) : npm run admin:reset
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { hashPassword } from '../src/auth/password';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

async function main() {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD ?? '';
  if (!email || !email.includes('@')) {
    throw new Error('SUPER_ADMIN_EMAIL manquant ou invalide dans le .env.');
  }
  if (password.length < 12) {
    throw new Error(
      'SUPER_ADMIN_PASSWORD doit contenir au moins 12 caractères.',
    );
  }

  const passwordHash = await hashPassword(password);
  const byEmail = await prisma.user.findUnique({ where: { email } });
  if (byEmail && !byEmail.isSuperAdmin) {
    throw new Error(
      `L'e-mail ${email} appartient déjà à un compte qui n'est pas Super Admin.`,
    );
  }
  const target =
    byEmail ??
    (await prisma.user.findFirst({
      where: { isSuperAdmin: true },
      orderBy: { createdAt: 'asc' },
    }));

  if (!target) {
    await prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName: 'Super',
        lastName: 'Admin',
        isSuperAdmin: true,
        emailVerifiedAt: new Date(),
      },
    });
    console.log(`Super Admin créé : ${email}`);
    return;
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: target.id },
      data: {
        email,
        passwordHash,
        status: 'ACTIVE',
        emailVerifiedAt: target.emailVerifiedAt ?? new Date(),
      },
    }),
    prisma.refreshToken.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
  console.log(
    target.email === email
      ? `Mot de passe du Super Admin mis à jour : ${email}`
      : `Super Admin mis à jour : ${target.email} → ${email} (mot de passe changé)`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

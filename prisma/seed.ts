// Données de départ : pays de lancement (Côte d'Ivoire) et ses moyens de paiement,
// thèmes de besoin, compte Super Admin.
// Les montants sont des valeurs indicatives : le Super Admin saisit les vraies valeurs.
// Le script est rejouable : il met à jour sans dupliquer.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  PaymentMethodType,
} from '../src/generated/prisma/client';
import { hashPassword } from '../src/auth/password';
import { DEFAULT_THEMES } from '../src/themes/default-themes';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

async function main() {
  const ivoryCoast = {
    iso2: 'CI',
    iso3: 'CIV',
    name: "Côte d'Ivoire",
    nameEn: "Côte d'Ivoire",
    phoneCode: '+225',
    phoneLength: 10,
    currencyCode: 'XOF',
    currencySymbol: 'FCFA',
    currencyDecimals: 0,
    timezone: 'Africa/Abidjan',
    defaultLocale: 'fr',
    flag: '🇨🇮',
    suggestedAmounts: [500, 1000, 2000, 5000],
    minAmount: 100,
    maxAmount: 1000000,
    isActive: true, // pays activé par défaut
  };

  const country = await prisma.country.upsert({
    where: { iso2: ivoryCoast.iso2 },
    update: {},
    create: ivoryCoast,
  });

  const methods = [
    {
      code: 'ORANGE_MONEY',
      name: 'Orange Money',
      type: PaymentMethodType.MOBILE_MONEY,
    },
    {
      code: 'MTN_MOMO',
      name: 'MTN MoMo',
      type: PaymentMethodType.MOBILE_MONEY,
    },
    {
      code: 'MOOV_MONEY',
      name: 'Moov Money',
      type: PaymentMethodType.MOBILE_MONEY,
    },
    { code: 'WAVE', name: 'Wave', type: PaymentMethodType.MOBILE_MONEY },
    { code: 'CARD', name: 'Carte bancaire', type: PaymentMethodType.CARD },
  ];

  for (const method of methods) {
    await prisma.countryPaymentMethod.upsert({
      where: { countryId_code: { countryId: country.id, code: method.code } },
      update: {},
      create: { ...method, countryId: country.id },
    });
  }

  console.log(
    `Pays initialisé : ${country.name} (${methods.length} moyens de paiement)`,
  );

  await seedThemes();
  await seedSuperAdmin();
}

// Thèmes de besoin : créés s'ils manquent ; ceux modifiés par le Super Admin ne sont pas écrasés
async function seedThemes() {
  let created = 0;
  for (const theme of DEFAULT_THEMES) {
    const existing = await prisma.theme.findUnique({
      where: { slug: theme.slug },
    });
    if (existing) continue;
    await prisma.theme.create({ data: theme });
    created++;
  }
  console.log(
    `Thèmes : ${created} créé(s), ${DEFAULT_THEMES.length - created} déjà présent(s)`,
  );
}

// Compte Super Admin : créé une seule fois, le mot de passe n'est jamais écrasé
async function seedSuperAdmin() {
  const email = process.env.SUPER_ADMIN_EMAIL?.toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  if (!email || !password) {
    console.log(
      'Super Admin non créé : SUPER_ADMIN_EMAIL et SUPER_ADMIN_PASSWORD absents.',
    );
    return;
  }
  if (password.length < 12) {
    throw new Error(
      'SUPER_ADMIN_PASSWORD doit contenir au moins 12 caractères.',
    );
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Super Admin déjà présent : ${email}`);
    return;
  }
  await prisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword(password),
      firstName: 'Super',
      lastName: 'Admin',
      isSuperAdmin: true,
      // Compte de confiance : pas de vérification par e-mail
      emailVerifiedAt: new Date(),
    },
  });
  console.log(`Super Admin créé : ${email}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

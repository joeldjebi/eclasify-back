-- CreateEnum
CREATE TYPE "ProviderFeesPaidBy" AS ENUM ('PAYER', 'PLATFORM');

-- AlterTable : pays existants et nouveaux = PAYER (le fidèle paie les frais FineoPay, compte actuel)
ALTER TABLE "countries" ADD COLUMN     "provider_fees_paid_by" "ProviderFeesPaidBy" NOT NULL DEFAULT 'PAYER';

-- AlterTable : mode figé à la création du paiement ; NULL pour les paiements existants (non réécrits)
ALTER TABLE "payments" ADD COLUMN     "provider_fees_paid_by" "ProviderFeesPaidBy";

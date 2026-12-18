-- Offrandes directes aux intercesseurs, vérification d'identité (KYC) et portefeuille INTERCESSOR.

-- AlterEnum (les nouvelles valeurs ne sont pas utilisées dans cette migration : comparaisons en texte)
ALTER TYPE "PaymentType" ADD VALUE 'INTERCESSOR_OFFERING';
ALTER TYPE "WalletOwnerType" ADD VALUE 'INTERCESSOR';

-- AlterTable : taux de frais de service des offrandes (par défaut 5 %, payés par le fidèle)
ALTER TABLE "countries"
  ADD COLUMN "offering_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN "card_offering_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 5;

-- AlterTable : la branche devient facultative (une offrande va à un intercesseur, pas à une branche)
ALTER TABLE "payments"
  ALTER COLUMN "branch_id" DROP NOT NULL,
  ADD COLUMN "intercessor_id" UUID,
  ADD COLUMN "prayer_request_id" UUID,
  ADD COLUMN "anonymous" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "payments" ADD CONSTRAINT "payments_intercessor_id_fkey"
  FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_prayer_request_id_fkey"
  FOREIGN KEY ("prayer_request_id") REFERENCES "prayer_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Un paiement a un bénéficiaire et un seul : un intercesseur (offrande) ou une branche (tous les autres)
ALTER TABLE "payments" ADD CONSTRAINT "payments_beneficiary_check" CHECK (
  (type::text = 'INTERCESSOR_OFFERING' AND intercessor_id IS NOT NULL AND branch_id IS NULL)
  OR (type::text <> 'INTERCESSOR_OFFERING' AND branch_id IS NOT NULL AND intercessor_id IS NULL)
);

CREATE INDEX "payments_intercessor_id_status_idx" ON "payments"("intercessor_id", "status");
CREATE INDEX "payments_prayer_request_id_idx" ON "payments"("prayer_request_id");

-- AlterTable : portefeuille d'un intercesseur
ALTER TABLE "wallets" ADD COLUMN "intercessor_id" UUID;
CREATE UNIQUE INDEX "wallets_intercessor_id_key" ON "wallets"("intercessor_id");
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_intercessor_id_fkey"
  FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_owner_check" CHECK (
  (owner_type::text = 'BRANCH' AND intercessor_id IS NULL)
  OR (owner_type::text = 'PLATFORM' AND branch_id IS NULL AND intercessor_id IS NULL)
  OR (owner_type::text = 'INTERCESSOR' AND intercessor_id IS NOT NULL AND branch_id IS NULL)
);

-- CreateTable
CREATE TABLE "intercessor_kyc" (
    "id" UUID NOT NULL,
    "intercessor_id" UUID NOT NULL,
    "full_name" VARCHAR(120) NOT NULL,
    "id_type" VARCHAR(40),
    "id_number_enc" TEXT NOT NULL,
    "selfie_media_id" UUID,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(500),
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "intercessor_kyc_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "intercessor_kyc_intercessor_id_key" ON "intercessor_kyc"("intercessor_id");
CREATE INDEX "intercessor_kyc_status_submitted_at_idx" ON "intercessor_kyc"("status", "submitted_at");

ALTER TABLE "intercessor_kyc" ADD CONSTRAINT "intercessor_kyc_intercessor_id_fkey"
  FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "intercessor_kyc" ADD CONSTRAINT "intercessor_kyc_selfie_media_id_fkey"
  FOREIGN KEY ("selfie_media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "intercessor_kyc" ADD CONSTRAINT "intercessor_kyc_reviewed_by_id_fkey"
  FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('FINEOPAY_LINK', 'FINEOPAY_PSP');

-- AlterTable : pays existants = FINEOPAY_LINK (rien ne change) ; taux carte (PSP seulement)
ALTER TABLE "countries"
  ADD COLUMN "payment_provider" "PaymentProvider" NOT NULL DEFAULT 'FINEOPAY_LINK',
  ADD COLUMN "card_seed_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN "card_shop_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 7,
  ADD COLUMN "card_ticket_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 10;

-- AlterTable : paiements existants = FINEOPAY_LINK
ALTER TABLE "payments"
  ADD COLUMN "provider" "PaymentProvider" NOT NULL DEFAULT 'FINEOPAY_LINK',
  ADD COLUMN "channel" TEXT,
  ADD COLUMN "partner_transaction_id" TEXT,
  ADD COLUMN "validation_data" JSONB;

-- CreateIndex
CREATE INDEX "payments_provider_status_idx" ON "payments"("provider", "status");

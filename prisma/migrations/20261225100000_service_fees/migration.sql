-- CreateEnum
CREATE TYPE "ServiceFeeBearer" AS ENUM ('PAYER', 'ORGANIZATION');

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "provider_fee_rate" DECIMAL(5,2),
ADD COLUMN     "seed_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 5,
ADD COLUMN     "shop_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 7,
ADD COLUMN     "ticket_service_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 10;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "seed_fee_bearer" "ServiceFeeBearer" NOT NULL DEFAULT 'PAYER',
ADD COLUMN     "shop_fee_bearer" "ServiceFeeBearer" NOT NULL DEFAULT 'PAYER',
ADD COLUMN     "ticket_fee_bearer" "ServiceFeeBearer" NOT NULL DEFAULT 'PAYER';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "fee_bearer" "ServiceFeeBearer",
ADD COLUMN     "provider_fee_estimate" DECIMAL(18,2),
ADD COLUMN     "provider_fee_rate" DECIMAL(5,2),
ADD COLUMN     "provider_fee_reported" DECIMAL(18,2),
ADD COLUMN     "service_fee_amount" DECIMAL(18,2),
ADD COLUMN     "service_fee_rate" DECIMAL(5,2),
ADD COLUMN     "total_amount" DECIMAL(18,2);

-- Valeurs par défaut des frais de service pour les pays existants (semences 5 %, boutique 7 %, billets 10 %)
UPDATE "countries"
SET "seed_service_fee_rate" = 5, "shop_service_fee_rate" = 7, "ticket_service_fee_rate" = 10;

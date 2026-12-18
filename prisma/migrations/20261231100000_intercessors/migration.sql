-- Intercesseurs : profils, engagements, pointages, rappels, signalements ; demandes sans église

-- CreateEnum
CREATE TYPE "IntercessionMode" AS ENUM ('ONCE', 'DAILY');

-- CreateEnum
CREATE TYPE "IntercessionStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'WITHDRAWN');

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "intercessors_per_request_max" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "requests_per_intercessor_max" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "prayer_requests" ADD COLUMN     "country_id" UUID,
ADD COLUMN     "intercessor_consent_at" TIMESTAMP(3),
ADD COLUMN     "to_intercessors" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "organization_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "intercessor_profiles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "display_name" VARCHAR(80) NOT NULL,
    "bio" VARCHAR(500) NOT NULL,
    "photo_url" TEXT,
    "organization_id" UUID,
    "country_id" UUID NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "verification_note" VARCHAR(500),
    "verified_at" TIMESTAMP(3),
    "suspended_at" TIMESTAMP(3),
    "profile_updated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "intercessor_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "intercessor_commitments" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "intercessor_id" UUID NOT NULL,
    "mode" "IntercessionMode" NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 1,
    "times" TEXT[],
    "note" VARCHAR(280),
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "status" "IntercessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "ended_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "intercessor_commitments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "intercessor_check_ins" (
    "id" UUID NOT NULL,
    "commitment_id" UUID NOT NULL,
    "local_date" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intercessor_check_ins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "intercessor_reminders" (
    "id" UUID NOT NULL,
    "commitment_id" UUID NOT NULL,
    "local_date" VARCHAR(10) NOT NULL,
    "time" VARCHAR(5) NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intercessor_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "intercessor_reports" (
    "id" UUID NOT NULL,
    "intercessor_id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intercessor_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "intercessor_profiles_user_id_key" ON "intercessor_profiles"("user_id");

-- CreateIndex
CREATE INDEX "intercessor_profiles_status_created_at_idx" ON "intercessor_profiles"("status", "created_at");

-- CreateIndex
CREATE INDEX "intercessor_profiles_country_id_status_idx" ON "intercessor_profiles"("country_id", "status");

-- CreateIndex
CREATE INDEX "intercessor_commitments_intercessor_id_status_idx" ON "intercessor_commitments"("intercessor_id", "status");

-- CreateIndex
CREATE INDEX "intercessor_commitments_request_id_status_idx" ON "intercessor_commitments"("request_id", "status");

-- CreateIndex
CREATE INDEX "intercessor_commitments_status_ends_at_idx" ON "intercessor_commitments"("status", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "intercessor_commitments_request_id_intercessor_id_key" ON "intercessor_commitments"("request_id", "intercessor_id");

-- CreateIndex
CREATE UNIQUE INDEX "intercessor_check_ins_commitment_id_local_date_key" ON "intercessor_check_ins"("commitment_id", "local_date");

-- CreateIndex
CREATE UNIQUE INDEX "intercessor_reminders_commitment_id_local_date_time_key" ON "intercessor_reminders"("commitment_id", "local_date", "time");

-- CreateIndex
CREATE INDEX "intercessor_reports_intercessor_id_created_at_idx" ON "intercessor_reports"("intercessor_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "intercessor_reports_intercessor_id_reporter_id_key" ON "intercessor_reports"("intercessor_id", "reporter_id");

-- CreateIndex
CREATE INDEX "prayer_requests_to_intercessors_status_created_at_idx" ON "prayer_requests"("to_intercessors", "status", "created_at");

-- AddForeignKey
ALTER TABLE "prayer_requests" ADD CONSTRAINT "prayer_requests_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_profiles" ADD CONSTRAINT "intercessor_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_profiles" ADD CONSTRAINT "intercessor_profiles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_profiles" ADD CONSTRAINT "intercessor_profiles_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_commitments" ADD CONSTRAINT "intercessor_commitments_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "prayer_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_commitments" ADD CONSTRAINT "intercessor_commitments_intercessor_id_fkey" FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_check_ins" ADD CONSTRAINT "intercessor_check_ins_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "intercessor_commitments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_reminders" ADD CONSTRAINT "intercessor_reminders_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "intercessor_commitments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_reports" ADD CONSTRAINT "intercessor_reports_intercessor_id_fkey" FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercessor_reports" ADD CONSTRAINT "intercessor_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Historique : pays de la demande = pays de l'église destinataire
UPDATE "prayer_requests" pr
SET "country_id" = o."country_id"
FROM "organizations" o
WHERE pr."organization_id" = o."id" AND pr."country_id" IS NULL;

-- Une demande a toujours un destinataire : une église, les intercesseurs, ou les deux
ALTER TABLE "prayer_requests"
  ADD CONSTRAINT "prayer_requests_recipient_check"
  CHECK ("organization_id" IS NOT NULL OR "to_intercessors");

-- Limites réglées par le Super Admin : 1 à 100
ALTER TABLE "countries"
  ADD CONSTRAINT "countries_intercessors_per_request_max_check" CHECK ("intercessors_per_request_max" BETWEEN 1 AND 100),
  ADD CONSTRAINT "countries_requests_per_intercessor_max_check" CHECK ("requests_per_intercessor_max" BETWEEN 1 AND 100);

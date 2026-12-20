-- Serviteurs de Dieu (profils solo, sans église) : types gérés par le Super Admin, profils, identité, abonnements, signalements
-- CreateEnum
CREATE TYPE "ServantSuspensionReason" AS ENUM ('ADMIN', 'CHURCH_ROLE');

-- CreateTable
CREATE TABLE "servant_types" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "name_en" VARCHAR(60),
    "name_plural" VARCHAR(60) NOT NULL,
    "name_plural_en" VARCHAR(60),
    "icon_key" VARCHAR(40) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "servant_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "servant_profiles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "display_name" VARCHAR(80) NOT NULL,
    "bio" VARCHAR(1000) NOT NULL,
    "photo_url" TEXT,
    "country_id" UUID NOT NULL,
    "city" VARCHAR(60),
    "links" JSONB,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "verification_note" VARCHAR(500),
    "verified_at" TIMESTAMP(3),
    "suspended_at" TIMESTAMP(3),
    "suspension_reason" "ServantSuspensionReason",
    "church_organization_id" UUID,
    "no_church_declared_at" TIMESTAMP(3) NOT NULL,
    "reactivation_requested_at" TIMESTAMP(3),
    "profile_updated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "servant_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "servant_kyc" (
    "id" UUID NOT NULL,
    "servant_id" UUID NOT NULL,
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

    CONSTRAINT "servant_kyc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "servant_follows" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "servant_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "servant_follows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "servant_reports" (
    "id" UUID NOT NULL,
    "servant_id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "servant_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "servant_types_slug_key" ON "servant_types"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "servant_profiles_user_id_key" ON "servant_profiles"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "servant_profiles_slug_key" ON "servant_profiles"("slug");

-- CreateIndex
CREATE INDEX "servant_profiles_status_created_at_idx" ON "servant_profiles"("status", "created_at");

-- CreateIndex
CREATE INDEX "servant_profiles_type_id_status_idx" ON "servant_profiles"("type_id", "status");

-- CreateIndex
CREATE INDEX "servant_profiles_country_id_status_idx" ON "servant_profiles"("country_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "servant_kyc_servant_id_key" ON "servant_kyc"("servant_id");

-- CreateIndex
CREATE INDEX "servant_kyc_status_submitted_at_idx" ON "servant_kyc"("status", "submitted_at");

-- CreateIndex
CREATE INDEX "servant_follows_servant_id_idx" ON "servant_follows"("servant_id");

-- CreateIndex
CREATE UNIQUE INDEX "servant_follows_user_id_servant_id_key" ON "servant_follows"("user_id", "servant_id");

-- CreateIndex
CREATE INDEX "servant_reports_servant_id_created_at_idx" ON "servant_reports"("servant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "servant_reports_servant_id_reporter_id_key" ON "servant_reports"("servant_id", "reporter_id");

-- AddForeignKey
ALTER TABLE "servant_profiles" ADD CONSTRAINT "servant_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_profiles" ADD CONSTRAINT "servant_profiles_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "servant_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_profiles" ADD CONSTRAINT "servant_profiles_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_profiles" ADD CONSTRAINT "servant_profiles_church_organization_id_fkey" FOREIGN KEY ("church_organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_kyc" ADD CONSTRAINT "servant_kyc_servant_id_fkey" FOREIGN KEY ("servant_id") REFERENCES "servant_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_kyc" ADD CONSTRAINT "servant_kyc_selfie_media_id_fkey" FOREIGN KEY ("selfie_media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_kyc" ADD CONSTRAINT "servant_kyc_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_follows" ADD CONSTRAINT "servant_follows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_follows" ADD CONSTRAINT "servant_follows_servant_id_fkey" FOREIGN KEY ("servant_id") REFERENCES "servant_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_reports" ADD CONSTRAINT "servant_reports_servant_id_fkey" FOREIGN KEY ("servant_id") REFERENCES "servant_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servant_reports" ADD CONSTRAINT "servant_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Types de départ : Pasteur et Prophète (le Super Admin pourra en ajouter)
INSERT INTO "servant_types" ("id", "slug", "name", "name_en", "name_plural", "name_plural_en", "icon_key", "sort_order", "is_active", "updated_at") VALUES
  (gen_random_uuid(), 'pasteur', 'Pasteur', 'Pastor', 'Pasteurs', 'Pastors', 'book', 10, true, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'prophete', 'Prophète', 'Prophet', 'Prophètes', 'Prophets', 'flame', 20, true, CURRENT_TIMESTAMP);

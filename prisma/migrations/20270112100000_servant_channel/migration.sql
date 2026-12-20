-- Chaîne d'un serviteur de Dieu : organisation de nature SERVANT_CHANNEL créée au premier envoi,
-- limites de durée par pays, durée maximale d'un média, signalement d'enseignement
-- CreateEnum
CREATE TYPE "OrganizationKind" AS ENUM ('CHURCH', 'SERVANT_CHANNEL');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN "kind" "OrganizationKind" NOT NULL DEFAULT 'CHURCH';

-- AlterTable
ALTER TABLE "servant_profiles" ADD COLUMN "channel_organization_id" UUID;

-- AlterTable
ALTER TABLE "countries" ADD COLUMN "servant_audio_max_minutes" INTEGER NOT NULL DEFAULT 90,
ADD COLUMN "servant_video_max_minutes" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "media_files" ADD COLUMN "max_duration_sec" INTEGER;

-- CreateTable
CREATE TABLE "teaching_reports" (
    "id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "reporter_id" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teaching_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "organizations_kind_verification_status_idx" ON "organizations"("kind", "verification_status");

-- CreateIndex
CREATE UNIQUE INDEX "servant_profiles_channel_organization_id_key" ON "servant_profiles"("channel_organization_id");

-- CreateIndex
CREATE INDEX "teaching_reports_teaching_id_created_at_idx" ON "teaching_reports"("teaching_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_reports_teaching_id_reporter_id_key" ON "teaching_reports"("teaching_id", "reporter_id");

-- AddForeignKey
ALTER TABLE "servant_profiles" ADD CONSTRAINT "servant_profiles_channel_organization_id_fkey" FOREIGN KEY ("channel_organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_reports" ADD CONSTRAINT "teaching_reports_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_reports" ADD CONSTRAINT "teaching_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

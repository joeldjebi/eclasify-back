-- CreateEnum
CREATE TYPE "TestimonyFormat" AS ENUM ('TEXT', 'VOICE', 'VIDEO');

-- AlterTable
ALTER TABLE "media_files" ADD COLUMN     "for_testimony" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "playback_progress" ADD COLUMN     "listened_sec" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "listened_synced_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "testimonies" ADD COLUMN     "attended_service" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "format" "TestimonyFormat" NOT NULL DEFAULT 'TEXT',
ADD COLUMN     "listened_percent" INTEGER,
ADD COLUMN     "media_consent_at" TIMESTAMP(3),
ADD COLUMN     "media_id" UUID,
ADD COLUMN     "series_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "testimonies_media_id_key" ON "testimonies"("media_id");

-- CreateIndex
CREATE INDEX "testimonies_series_id_status_idx" ON "testimonies"("series_id", "status");

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "series"("id") ON DELETE SET NULL ON UPDATE CASCADE;


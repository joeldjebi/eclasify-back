-- Témoignages d'exaucement en note vocale ou en vidéo (même traitement que les témoignages de prédication)
-- AlterTable
ALTER TABLE "prayer_testimonies" ADD COLUMN     "format" "TestimonyFormat" NOT NULL DEFAULT 'TEXT',
ADD COLUMN     "media_consent_at" TIMESTAMP(3),
ADD COLUMN     "media_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "prayer_testimonies_media_id_key" ON "prayer_testimonies"("media_id");

-- AddForeignKey
ALTER TABLE "prayer_testimonies" ADD CONSTRAINT "prayer_testimonies_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;


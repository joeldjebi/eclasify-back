-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "logo_media_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "organizations_logo_media_id_key" ON "organizations"("logo_media_id");

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_logo_media_id_fkey" FOREIGN KEY ("logo_media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;


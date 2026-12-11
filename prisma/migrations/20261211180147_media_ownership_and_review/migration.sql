-- AlterTable
ALTER TABLE "media_files" ADD COLUMN     "error" TEXT,
ADD COLUMN     "organization_id" UUID,
ADD COLUMN     "original_name" TEXT,
ADD COLUMN     "uploaded_by_id" UUID;

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN     "review_note" TEXT;

-- CreateIndex
CREATE INDEX "media_files_status_idx" ON "media_files"("status");

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

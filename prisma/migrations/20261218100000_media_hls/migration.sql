-- CreateEnum
CREATE TYPE "HlsStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- AlterTable
ALTER TABLE "media_files" ADD COLUMN     "download_path" TEXT,
ADD COLUMN     "download_size_bytes" BIGINT,
ADD COLUMN     "hls_audio_master_path" TEXT,
ADD COLUMN     "hls_error" TEXT,
ADD COLUMN     "hls_master_path" TEXT,
ADD COLUMN     "hls_prefix" TEXT,
ADD COLUMN     "hls_ready_at" TIMESTAMP(3),
ADD COLUMN     "hls_size_bytes" BIGINT,
ADD COLUMN     "hls_status" "HlsStatus",
ADD COLUMN     "hls_variants" JSONB;

-- CreateIndex
CREATE INDEX "media_files_hls_status_idx" ON "media_files"("hls_status");


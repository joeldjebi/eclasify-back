-- Doublage humain : pistes audio par (média, langue), enregistrements d'église hors médiathèque
-- CreateEnum
CREATE TYPE "DubStatus" AS ENUM ('PROCESSING', 'READY', 'FAILED');

-- AlterTable
ALTER TABLE "media_files" ADD COLUMN     "for_dubbing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "silent_variants" JSONB;

-- CreateTable
CREATE TABLE "dub_tracks" (
    "id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "language" VARCHAR(2) NOT NULL,
    "source" VARCHAR(10) NOT NULL DEFAULT 'HUMAN',
    "source_media_id" UUID,
    "status" "DubStatus" NOT NULL DEFAULT 'PROCESSING',
    "error" VARCHAR(500),
    "published" BOOLEAN NOT NULL DEFAULT false,
    "offset_ms" INTEGER NOT NULL DEFAULT 0,
    "duration_sec" DOUBLE PRECISION,
    "version" INTEGER NOT NULL DEFAULT 0,
    "storage_prefix" TEXT,
    "variants" JSONB,
    "size_bytes" BIGINT,
    "download_path" TEXT,
    "download_size_bytes" BIGINT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "run_after" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dub_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dub_tracks_status_run_after_idx" ON "dub_tracks"("status", "run_after");

-- CreateIndex
CREATE UNIQUE INDEX "dub_tracks_media_id_language_key" ON "dub_tracks"("media_id", "language");

-- AddForeignKey
ALTER TABLE "dub_tracks" ADD CONSTRAINT "dub_tracks_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dub_tracks" ADD CONSTRAINT "dub_tracks_source_media_id_fkey" FOREIGN KEY ("source_media_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

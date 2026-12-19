-- Sous-titres automatiques : file de tâches, pistes par (média, langue), réglage de publication par église
-- CreateEnum
CREATE TYPE "SubtitleJobStatus" AS ENUM ('QUEUED', 'TRANSCRIBING', 'TRANSLATING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "SubtitleSource" AS ENUM ('TRANSCRIPTION', 'TRANSLATION', 'EDITED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "subtitles_auto_publish" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "subtitle_jobs" (
    "id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "source_language" VARCHAR(2) NOT NULL,
    "status" "SubtitleJobStatus" NOT NULL DEFAULT 'QUEUED',
    "error" VARCHAR(500),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "force" BOOLEAN NOT NULL DEFAULT false,
    "run_after" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subtitle_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subtitle_tracks" (
    "id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "language" VARCHAR(2) NOT NULL,
    "source" "SubtitleSource" NOT NULL,
    "translated" BOOLEAN NOT NULL DEFAULT false,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "cues" JSONB NOT NULL,
    "cues_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subtitle_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subtitle_jobs_media_id_key" ON "subtitle_jobs"("media_id");

-- CreateIndex
CREATE INDEX "subtitle_jobs_status_run_after_idx" ON "subtitle_jobs"("status", "run_after");

-- CreateIndex
CREATE UNIQUE INDEX "subtitle_tracks_media_id_language_key" ON "subtitle_tracks"("media_id", "language");

-- AddForeignKey
ALTER TABLE "subtitle_jobs" ADD CONSTRAINT "subtitle_jobs_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subtitle_tracks" ADD CONSTRAINT "subtitle_tracks_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;


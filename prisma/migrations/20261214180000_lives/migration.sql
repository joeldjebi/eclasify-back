-- CreateEnum
CREATE TYPE "LivePlatform" AS ENUM ('YOUTUBE', 'FACEBOOK', 'TIKTOK');

-- CreateEnum
CREATE TYPE "LiveStatus" AS ENUM ('SCHEDULED', 'LIVE', 'ENDED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "facebook_page_url" VARCHAR(300),
ADD COLUMN     "tiktok_username" VARCHAR(60),
ADD COLUMN     "youtube_channel_url" VARCHAR(300);

-- CreateTable
CREATE TABLE "live_streams" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID,
    "platform" "LivePlatform" NOT NULL,
    "url" VARCHAR(600) NOT NULL,
    "video_id" VARCHAR(40),
    "title" VARCHAR(160) NOT NULL,
    "description" VARCHAR(2000),
    "status" "LiveStatus" NOT NULL DEFAULT 'SCHEDULED',
    "scheduled_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "hidden_by_admin" BOOLEAN NOT NULL DEFAULT false,
    "admin_hidden_reason" VARCHAR(500),
    "admin_hidden_at" TIMESTAMP(3),
    "youtube_checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_streams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_streams_status_scheduled_at_idx" ON "live_streams"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "live_streams_organization_id_status_idx" ON "live_streams"("organization_id", "status");

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_streams" ADD CONSTRAINT "live_streams_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;


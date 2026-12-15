-- CreateEnum
CREATE TYPE "PrayerVisibility" AS ENUM ('PASTOR_ONLY', 'PRAYER_TEAM');

-- CreateEnum
CREATE TYPE "PrayerStatus" AS ENUM ('RECEIVED', 'PRAYED', 'ANSWERED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PrayerContactChannel" AS ENUM ('CALL', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "PrayerWallStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "BranchRoleType" ADD VALUE 'PRAYER_TEAM';

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "help_lines" JSONB;

-- CreateTable
CREATE TABLE "prayer_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "need_id" UUID,
    "text_enc" TEXT NOT NULL,
    "visibility" "PrayerVisibility" NOT NULL DEFAULT 'PASTOR_ONLY',
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "contact_me" BOOLEAN NOT NULL DEFAULT false,
    "contact_channel" "PrayerContactChannel",
    "status" "PrayerStatus" NOT NULL DEFAULT 'RECEIVED',
    "prayed_count" INTEGER NOT NULL DEFAULT 0,
    "last_prayed_at" TIMESTAMP(3),
    "first_viewed_at" TIMESTAMP(3),
    "note_enc" TEXT,
    "assigned_to_id" UUID,
    "abuse_reported_at" TIMESTAMP(3),
    "abuse_reported_by_id" UUID,
    "answered_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "last_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prayer_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prayer_quota_events" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prayer_quota_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prayer_wall_posts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID,
    "text" VARCHAR(280) NOT NULL,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "status" "PrayerWallStatus" NOT NULL DEFAULT 'PENDING',
    "rejection_reason" VARCHAR(500),
    "moderated_by_id" UUID,
    "moderated_at" TIMESTAMP(3),
    "pray_count" INTEGER NOT NULL DEFAULT 0,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "hidden_by_admin" BOOLEAN NOT NULL DEFAULT false,
    "hidden_reason" VARCHAR(500),
    "hidden_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prayer_wall_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prayer_wall_prayers" (
    "post_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prayer_wall_prayers_pkey" PRIMARY KEY ("post_id","user_id")
);

-- CreateTable
CREATE TABLE "prayer_wall_reports" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "prayer_wall_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prayer_requests_organization_id_status_created_at_idx" ON "prayer_requests"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "prayer_requests_user_id_created_at_idx" ON "prayer_requests"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "prayer_requests_status_last_activity_at_idx" ON "prayer_requests"("status", "last_activity_at");

-- CreateIndex
CREATE INDEX "prayer_quota_events_user_id_created_at_idx" ON "prayer_quota_events"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prayer_wall_posts_request_id_key" ON "prayer_wall_posts"("request_id");

-- CreateIndex
CREATE INDEX "prayer_wall_posts_status_is_hidden_created_at_idx" ON "prayer_wall_posts"("status", "is_hidden", "created_at");

-- CreateIndex
CREATE INDEX "prayer_wall_posts_organization_id_status_is_hidden_created__idx" ON "prayer_wall_posts"("organization_id", "status", "is_hidden", "created_at");

-- CreateIndex
CREATE INDEX "prayer_wall_posts_user_id_idx" ON "prayer_wall_posts"("user_id");

-- CreateIndex
CREATE INDEX "prayer_wall_reports_post_id_resolved_at_idx" ON "prayer_wall_reports"("post_id", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "prayer_wall_reports_post_id_user_id_key" ON "prayer_wall_reports"("post_id", "user_id");

-- AddForeignKey
ALTER TABLE "prayer_requests" ADD CONSTRAINT "prayer_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_requests" ADD CONSTRAINT "prayer_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_requests" ADD CONSTRAINT "prayer_requests_need_id_fkey" FOREIGN KEY ("need_id") REFERENCES "life_needs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_requests" ADD CONSTRAINT "prayer_requests_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_quota_events" ADD CONSTRAINT "prayer_quota_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_posts" ADD CONSTRAINT "prayer_wall_posts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_posts" ADD CONSTRAINT "prayer_wall_posts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_posts" ADD CONSTRAINT "prayer_wall_posts_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "prayer_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_posts" ADD CONSTRAINT "prayer_wall_posts_moderated_by_id_fkey" FOREIGN KEY ("moderated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_prayers" ADD CONSTRAINT "prayer_wall_prayers_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "prayer_wall_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_prayers" ADD CONSTRAINT "prayer_wall_prayers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_reports" ADD CONSTRAINT "prayer_wall_reports_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "prayer_wall_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prayer_wall_reports" ADD CONSTRAINT "prayer_wall_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


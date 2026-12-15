-- CreateEnum
CREATE TYPE "LiveReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "live_streams" ADD COLUMN     "review_reason" VARCHAR(500),
ADD COLUMN     "review_status" "LiveReviewStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_id" UUID;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "live_trusted" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "live_streams_review_status_created_at_idx" ON "live_streams"("review_status", "created_at");


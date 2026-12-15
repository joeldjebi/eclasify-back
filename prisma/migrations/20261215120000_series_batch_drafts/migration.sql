-- AlterTable
ALTER TABLE "series" ADD COLUMN     "is_draft" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN     "batch_draft_id" UUID;

-- CreateTable
CREATE TABLE "series_batch_drafts" (
    "id" UUID NOT NULL,
    "series_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "created_series" BOOLEAN NOT NULL DEFAULT false,
    "plan" JSONB,
    "defaults" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "series_batch_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "series_batch_drafts_owner_id_idx" ON "series_batch_drafts"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "series_batch_drafts_series_id_owner_id_key" ON "series_batch_drafts"("series_id", "owner_id");

-- CreateIndex
CREATE INDEX "teachings_batch_draft_id_idx" ON "teachings"("batch_draft_id");

-- AddForeignKey
ALTER TABLE "series_batch_drafts" ADD CONSTRAINT "series_batch_drafts_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "series_batch_drafts" ADD CONSTRAINT "series_batch_drafts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teachings" ADD CONSTRAINT "teachings_batch_draft_id_fkey" FOREIGN KEY ("batch_draft_id") REFERENCES "series_batch_drafts"("id") ON DELETE SET NULL ON UPDATE CASCADE;


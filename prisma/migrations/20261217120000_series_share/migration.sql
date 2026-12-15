-- AlterTable
ALTER TABLE "shares" ADD COLUMN     "series_id" UUID,
ALTER COLUMN "teaching_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "shares_series_id_created_at_idx" ON "shares"("series_id", "created_at");

-- AddForeignKey
ALTER TABLE "shares" ADD CONSTRAINT "shares_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "series"("id") ON DELETE CASCADE ON UPDATE CASCADE;


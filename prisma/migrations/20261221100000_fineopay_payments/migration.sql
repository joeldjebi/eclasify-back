-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "checkout_url" TEXT,
ADD COLUMN     "commission_amount" DECIMAL(18,2),
ADD COLUMN     "commission_rate" DECIMAL(5,2),
ADD COLUMN     "expires_at" TIMESTAMP(3),
ADD COLUMN     "failure_reason" TEXT,
ADD COLUMN     "live_id" UUID,
ADD COLUMN     "net_amount" DECIMAL(18,2),
ADD COLUMN     "receipt_number" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "payments_receipt_number_key" ON "payments"("receipt_number");

-- CreateIndex
CREATE INDEX "payments_status_created_at_idx" ON "payments"("status", "created_at");

-- CreateIndex
CREATE INDEX "payments_live_id_idx" ON "payments"("live_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_live_id_fkey" FOREIGN KEY ("live_id") REFERENCES "live_streams"("id") ON DELETE SET NULL ON UPDATE CASCADE;


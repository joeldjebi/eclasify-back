-- AlterEnum
ALTER TYPE "WithdrawalStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "min_withdrawal_amount" DECIMAL(18,2);

-- AlterTable
ALTER TABLE "withdrawals" ADD COLUMN     "approved_at" TIMESTAMP(3),
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "closed_by_id" UUID,
ADD COLUMN     "holder_name" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "note" TEXT,
ADD COLUMN     "paid_by_id" UUID,
ADD COLUMN     "provider" TEXT;

-- CreateIndex
CREATE INDEX "withdrawals_wallet_id_status_idx" ON "withdrawals"("wallet_id", "status");

-- CreateIndex
CREATE INDEX "withdrawals_status_created_at_idx" ON "withdrawals"("status", "created_at");

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Le défaut ne sert qu'aux lignes éventuelles déjà présentes
ALTER TABLE "withdrawals" ALTER COLUMN "holder_name" DROP DEFAULT;

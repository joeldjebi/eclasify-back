-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "withdrawal_fee_rate" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "withdrawals" ADD COLUMN     "fee_amount" DECIMAL(18,2),
ADD COLUMN     "fee_rate" DECIMAL(5,2),
ADD COLUMN     "net_amount" DECIMAL(18,2);

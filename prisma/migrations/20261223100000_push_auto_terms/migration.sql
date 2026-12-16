-- CreateEnum
CREATE TYPE "PushCampaignKind" AS ENUM ('MANUAL', 'AUTO', 'AUTO_DISCOVERY');

-- AlterTable
ALTER TABLE "live_streams" ADD COLUMN     "auto_pushed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "push_campaigns" ADD COLUMN     "body_en" VARCHAR(500),
ADD COLUMN     "data_type" VARCHAR(20),
ADD COLUMN     "kind" "PushCampaignKind" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "title_en" VARCHAR(100);

-- AlterTable
ALTER TABLE "push_deliveries" ADD COLUMN     "locale" VARCHAR(5);

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN     "auto_pushed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "terms_accepted_at" TIMESTAMP(3),
ADD COLUMN     "terms_version" VARCHAR(20);

-- CreateIndex
CREATE INDEX "push_campaigns_kind_created_at_idx" ON "push_campaigns"("kind", "created_at");

-- CreateIndex
CREATE INDEX "push_deliveries_user_id_created_at_idx" ON "push_deliveries"("user_id", "created_at");


-- Contenus déjà publiés / lives déjà passés avant cette version : jamais annoncés (pas de rafale au déploiement)
UPDATE "teachings" SET "auto_pushed_at" = now() WHERE "status" = 'PUBLISHED';
UPDATE "live_streams" SET "auto_pushed_at" = now();

-- Notifications d'accompagnement (populaire chez vous, témoignages sur un message écouté)
ALTER TYPE "PushCampaignKind" ADD VALUE 'COMPANION';

ALTER TABLE "users" ADD COLUMN "push_companion_muted" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "push_companion_sends" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "local_date" VARCHAR(10) NOT NULL,
    "type" VARCHAR(20) NOT NULL,
    "content_id" UUID NOT NULL,
    "campaign_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_companion_sends_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "push_companion_sends_user_id_local_date_key" ON "push_companion_sends"("user_id", "local_date");
CREATE INDEX "push_companion_sends_user_id_created_at_idx" ON "push_companion_sends"("user_id", "created_at");

ALTER TABLE "push_companion_sends" ADD CONSTRAINT "push_companion_sends_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

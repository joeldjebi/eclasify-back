-- Intercesseurs, ajustements : historique conservé, raison de fin, pointage par créneau, sanction

-- CreateEnum
CREATE TYPE "IntercessionEndReason" AS ENUM ('ANSWERED', 'CLOSED', 'REQUEST_DELETED', 'EXPIRED', 'WITHDRAWN', 'SUSPENDED');

-- Les engagements survivent à la suppression du sujet (request_id devient NULL)
ALTER TABLE "intercessor_commitments" DROP CONSTRAINT "intercessor_commitments_request_id_fkey";
ALTER TABLE "intercessor_commitments"
  ADD COLUMN "end_reason" "IntercessionEndReason",
  ALTER COLUMN "request_id" DROP NOT NULL;
ALTER TABLE "intercessor_commitments" ADD CONSTRAINT "intercessor_commitments_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "prayer_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Données existantes : raison de fin déduite du statut
UPDATE "intercessor_commitments" SET "end_reason" = 'WITHDRAWN' WHERE "status" = 'WITHDRAWN';
UPDATE "intercessor_commitments" SET "end_reason" = 'EXPIRED' WHERE "status" = 'COMPLETED';

-- Pointage par créneau : les pointages existants sont rattachés au premier créneau de l'engagement
DROP INDEX "intercessor_check_ins_commitment_id_local_date_key";
ALTER TABLE "intercessor_check_ins" ADD COLUMN "time" VARCHAR(5);
UPDATE "intercessor_check_ins" k
SET "time" = COALESCE(c."times"[1], '00:00')
FROM "intercessor_commitments" c
WHERE k."commitment_id" = c."id";
UPDATE "intercessor_check_ins" SET "time" = '00:00' WHERE "time" IS NULL;
ALTER TABLE "intercessor_check_ins" ALTER COLUMN "time" SET NOT NULL;
CREATE UNIQUE INDEX "intercessor_check_ins_commitment_id_local_date_time_key" ON "intercessor_check_ins"("commitment_id", "local_date", "time");

-- Sanction après suppression d'un sujet porté (durée réglée par pays, 0 = désactivée)
ALTER TABLE "countries"
  ADD COLUMN "prayer_delete_cooldown_days" INTEGER NOT NULL DEFAULT 7,
  ADD CONSTRAINT "countries_prayer_delete_cooldown_days_check" CHECK ("prayer_delete_cooldown_days" BETWEEN 0 AND 90);

CREATE TABLE "prayer_request_penalties" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" VARCHAR(60) NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prayer_request_penalties_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "prayer_request_penalties_user_id_until_idx" ON "prayer_request_penalties"("user_id", "until");
CREATE INDEX "prayer_request_penalties_until_idx" ON "prayer_request_penalties"("until");
ALTER TABLE "prayer_request_penalties" ADD CONSTRAINT "prayer_request_penalties_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

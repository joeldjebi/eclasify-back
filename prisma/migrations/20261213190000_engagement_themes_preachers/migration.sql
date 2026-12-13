-- Engagement : thèmes de besoin, « J'aime », partages suivis, écoutes qualifiées,
-- abonnements aux prédicateurs et présentation publique des prédicateurs (titre, bio)
-- CreateEnum
CREATE TYPE "ShareChannel" AS ENUM ('WHATSAPP', 'FACEBOOK', 'COPY', 'OTHER');

-- DropForeignKey
ALTER TABLE "follows" DROP CONSTRAINT "follows_branch_id_fkey";

-- DropForeignKey
ALTER TABLE "follows" DROP CONSTRAINT "follows_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "follows" DROP CONSTRAINT "follows_user_id_fkey";

-- AlterTable
ALTER TABLE "follows" ADD COLUMN     "preacher_id" UUID;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "bio" VARCHAR(1000),
ADD COLUMN     "preacher_title" VARCHAR(80);

-- CreateTable
CREATE TABLE "themes" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "icon_key" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "themes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teaching_themes" (
    "teaching_id" UUID NOT NULL,
    "theme_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teaching_themes_pkey" PRIMARY KEY ("teaching_id","theme_id")
);

-- CreateTable
CREATE TABLE "likes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "likes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shares" (
    "id" UUID NOT NULL,
    "code" VARCHAR(16) NOT NULL,
    "teaching_id" UUID NOT NULL,
    "user_id" UUID,
    "device_hash" VARCHAR(64),
    "ip_hash" VARCHAR(64),
    "channel" "ShareChannel",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_opens" (
    "id" UUID NOT NULL,
    "share_id" UUID NOT NULL,
    "user_id" UUID,
    "visitor_hash" VARCHAR(64) NOT NULL,
    "day" DATE NOT NULL,
    "self_open" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_opens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qualified_listens" (
    "id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "user_id" UUID,
    "listener_key" VARCHAR(80) NOT NULL,
    "day" DATE NOT NULL,
    "position_sec" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qualified_listens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "themes_slug_key" ON "themes"("slug");

-- CreateIndex
CREATE INDEX "teaching_themes_theme_id_idx" ON "teaching_themes"("theme_id");

-- CreateIndex
CREATE INDEX "likes_teaching_id_created_at_idx" ON "likes"("teaching_id", "created_at");

-- CreateIndex
CREATE INDEX "likes_user_id_created_at_idx" ON "likes"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "likes_user_id_teaching_id_key" ON "likes"("user_id", "teaching_id");

-- CreateIndex
CREATE UNIQUE INDEX "shares_code_key" ON "shares"("code");

-- CreateIndex
CREATE INDEX "shares_teaching_id_created_at_idx" ON "shares"("teaching_id", "created_at");

-- CreateIndex
CREATE INDEX "share_opens_created_at_idx" ON "share_opens"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "share_opens_share_id_visitor_hash_day_key" ON "share_opens"("share_id", "visitor_hash", "day");

-- CreateIndex
CREATE INDEX "qualified_listens_created_at_idx" ON "qualified_listens"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "qualified_listens_teaching_id_listener_key_day_key" ON "qualified_listens"("teaching_id", "listener_key", "day");

-- CreateIndex
CREATE INDEX "follows_organization_id_idx" ON "follows"("organization_id");

-- CreateIndex
CREATE INDEX "follows_preacher_id_idx" ON "follows"("preacher_id");

-- CreateIndex
CREATE UNIQUE INDEX "follows_user_id_preacher_id_key" ON "follows"("user_id", "preacher_id");

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_preacher_id_fkey" FOREIGN KEY ("preacher_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_themes" ADD CONSTRAINT "teaching_themes_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_themes" ADD CONSTRAINT "teaching_themes_theme_id_fkey" FOREIGN KEY ("theme_id") REFERENCES "themes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "likes" ADD CONSTRAINT "likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "likes" ADD CONSTRAINT "likes_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shares" ADD CONSTRAINT "shares_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shares" ADD CONSTRAINT "shares_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_opens" ADD CONSTRAINT "share_opens_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_opens" ADD CONSTRAINT "share_opens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qualified_listens" ADD CONSTRAINT "qualified_listens_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qualified_listens" ADD CONSTRAINT "qualified_listens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Un abonnement vise une seule cible : ministère, branche ou prédicateur
-- (NOT VALID : n'examine pas les lignes déjà présentes)
ALTER TABLE "follows" ADD CONSTRAINT "follows_single_target_check" CHECK (num_nonnulls("organization_id", "branch_id", "preacher_id") = 1) NOT VALID;

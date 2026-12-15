-- CreateEnum
CREATE TYPE "ImpactReason" AS ENUM ('CONSOLED', 'STRENGTHENED', 'FREED', 'MOVED_FORWARD', 'ANSWERED');

-- CreateEnum
CREATE TYPE "TestimonyStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "teaching_impacts" (
    "id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reasons" "ImpactReason"[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teaching_impacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "testimonies" (
    "id" UUID NOT NULL,
    "impact_id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "text" VARCHAR(500) NOT NULL,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "status" "TestimonyStatus" NOT NULL DEFAULT 'PENDING',
    "rejection_reason" VARCHAR(500),
    "moderated_by_id" UUID,
    "moderated_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "hidden_by_admin" BOOLEAN NOT NULL DEFAULT false,
    "hidden_reason" VARCHAR(500),
    "hidden_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "testimonies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "testimony_reports" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "testimony_id" UUID NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "testimony_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "life_needs" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "short_label" TEXT NOT NULL,
    "icon_key" TEXT NOT NULL,
    "theme_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "life_needs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "teaching_impacts_user_id_created_at_idx" ON "teaching_impacts"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_impacts_teaching_id_user_id_key" ON "teaching_impacts"("teaching_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "testimonies_impact_id_key" ON "testimonies"("impact_id");

-- CreateIndex
CREATE INDEX "testimonies_teaching_id_status_is_hidden_moderated_at_idx" ON "testimonies"("teaching_id", "status", "is_hidden", "moderated_at");

-- CreateIndex
CREATE INDEX "testimonies_status_is_hidden_moderated_at_idx" ON "testimonies"("status", "is_hidden", "moderated_at");

-- CreateIndex
CREATE INDEX "testimonies_user_id_idx" ON "testimonies"("user_id");

-- CreateIndex
CREATE INDEX "testimony_reports_testimony_id_resolved_at_idx" ON "testimony_reports"("testimony_id", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "testimony_reports_user_id_testimony_id_key" ON "testimony_reports"("user_id", "testimony_id");

-- CreateIndex
CREATE UNIQUE INDEX "life_needs_slug_key" ON "life_needs"("slug");

-- AddForeignKey
ALTER TABLE "teaching_impacts" ADD CONSTRAINT "teaching_impacts_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_impacts" ADD CONSTRAINT "teaching_impacts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_impact_id_fkey" FOREIGN KEY ("impact_id") REFERENCES "teaching_impacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimonies" ADD CONSTRAINT "testimonies_moderated_by_id_fkey" FOREIGN KEY ("moderated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimony_reports" ADD CONSTRAINT "testimony_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "testimony_reports" ADD CONSTRAINT "testimony_reports_testimony_id_fkey" FOREIGN KEY ("testimony_id") REFERENCES "testimonies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "life_needs" ADD CONSTRAINT "life_needs_theme_id_fkey" FOREIGN KEY ("theme_id") REFERENCES "themes"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Données : thèmes de besoin manquants et « Pour ce que vous vivez » (idempotent, ne modifie
-- jamais un thème existant, que le Super Admin a pu renommer ou désactiver)
INSERT INTO "themes" ("id", "slug", "name", "icon_key", "sort_order", "is_active", "created_at", "updated_at") VALUES
  (gen_random_uuid(), 'famille-couple', 'Famille & couple', 'family', 30, true, NOW(), NOW()),
  (gen_random_uuid(), 'guerison-delivrance', 'Guérison & délivrance', 'healing', 40, true, NOW(), NOW()),
  (gen_random_uuid(), 'finances-travail', 'Finances & travail', 'finance', 50, true, NOW(), NOW()),
  (gen_random_uuid(), 'jeunesse', 'Jeunesse', 'youth', 60, true, NOW(), NOW()),
  (gen_random_uuid(), 'deuil', 'Deuil & perte', 'grief', 130, true, NOW(), NOW()),
  (gen_random_uuid(), 'anxiete-peur', 'Anxiété & peur', 'anxiety', 140, true, NOW(), NOW()),
  (gen_random_uuid(), 'doute-questions', 'Doute & questions', 'doubt', 150, true, NOW(), NOW()),
  (gen_random_uuid(), 'pardon', 'Pardon', 'forgiveness', 160, true, NOW(), NOW()),
  (gen_random_uuid(), 'nouveau-croyant', 'Nouveau croyant', 'new-believer', 170, true, NOW(), NOW())
ON CONFLICT ("slug") DO NOTHING;

INSERT INTO "life_needs" ("id", "slug", "label", "short_label", "icon_key", "theme_id", "sort_order", "is_active", "created_at", "updated_at")
SELECT gen_random_uuid(), n.slug, n.label, n.short_label, n.icon_key, t.id, n.sort_order, true, NOW(), NOW()
FROM (VALUES
  ('deuil', 'Je traverse un deuil', 'Deuil', 'grief', 'deuil', 10),
  ('anxiete', 'Je suis inquiet, j''ai peur', 'Anxiété', 'anxiety', 'anxiete-peur', 20),
  ('couple', 'Mon couple traverse une épreuve', 'Couple', 'family', 'famille-couple', 30),
  ('finances', 'J''ai des difficultés financières', 'Finances', 'finance', 'finances-travail', 40),
  ('maladie', 'La maladie me touche, moi ou un proche', 'Maladie', 'healing', 'guerison-delivrance', 50),
  ('doute', 'Je doute, j''ai des questions', 'Doute', 'doubt', 'doute-questions', 60),
  ('pardon', 'J''ai du mal à pardonner', 'Pardon', 'forgiveness', 'pardon', 70),
  ('nouveau-croyant', 'Je viens de donner ma vie à Jésus', 'Nouveau croyant', 'new-believer', 'nouveau-croyant', 80),
  ('jeunesse', 'Je suis jeune et je cherche ma voie', 'Jeunesse', 'youth', 'jeunesse', 90)
) AS n(slug, label, short_label, icon_key, theme_slug, sort_order)
JOIN "themes" t ON t.slug = n.theme_slug
ON CONFLICT ("slug") DO NOTHING;

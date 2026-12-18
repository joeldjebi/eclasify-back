-- Mur de prière : publications sans église (demandes envoyées seulement aux intercesseurs, validées par le Super Admin)
ALTER TABLE "prayer_wall_posts" ALTER COLUMN "organization_id" DROP NOT NULL;

-- File du Super Admin et filtre « intercesseurs » (index partiel : non exprimable dans schema.prisma)
CREATE INDEX "prayer_wall_posts_no_org_status_created_at_idx"
  ON "prayer_wall_posts" ("status", "created_at")
  WHERE "organization_id" IS NULL;

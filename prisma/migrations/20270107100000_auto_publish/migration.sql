-- Publication automatique des témoignages d'exaucement et des publications du mur sans église
-- (le Super Admin peut repasser un pays en validation manuelle)
ALTER TABLE "countries" ADD COLUMN "testimony_auto_publish" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "countries" ADD COLUMN "wall_auto_publish" BOOLEAN NOT NULL DEFAULT true;

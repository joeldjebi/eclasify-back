-- Le fidèle choisit, par demande, d'être prévenu à chaque prière pointée par un intercesseur
ALTER TABLE "prayer_requests" ADD COLUMN "notify_on_prayer" BOOLEAN NOT NULL DEFAULT true;

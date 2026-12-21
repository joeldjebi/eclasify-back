-- Doublage automatique lancé d'office : repère « déjà mis en file » (une seule fois par média)
ALTER TABLE "media_files" ADD COLUMN "auto_dub_at" TIMESTAMP(3);

-- Les médias déjà doublés (ou en cours) ne sont pas repris
UPDATE "media_files" m SET "auto_dub_at" = (now() AT TIME ZONE 'UTC')
WHERE EXISTS (SELECT 1 FROM "dub_tracks" d WHERE d."media_id" = m."id");

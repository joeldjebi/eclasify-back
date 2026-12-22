-- Enseignement YouTube : lu avec le lecteur officiel intégré, sans fichier
ALTER TABLE "teachings" ADD COLUMN "youtube_video_id" VARCHAR(11),
ADD COLUMN "external_duration_sec" INTEGER;

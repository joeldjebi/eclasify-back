-- Doublage automatique : voix de synthèse lisant les sous-titres traduits (source = 'AI')
ALTER TABLE "dub_tracks" ADD COLUMN "voice" VARCHAR(10);
ALTER TABLE "dub_tracks" ADD COLUMN "subtitles_at" TIMESTAMP(3);
ALTER TABLE "dub_tracks" ADD COLUMN "fast_share" DOUBLE PRECISION;

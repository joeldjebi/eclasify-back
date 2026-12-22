-- Films, documentaires et dramas : genre, mention d'âge, affiche verticale, accès, droits,
-- validation du premier film de chaque ministère par le Super Admin

-- CreateEnum
CREATE TYPE "ContentGenre" AS ENUM ('MESSAGE', 'FILM', 'DOCUMENTARY', 'DRAMA');

-- CreateEnum
CREATE TYPE "AgeRating" AS ENUM ('ALL', 'AGE_12', 'AGE_16');

-- CreateEnum
CREATE TYPE "ContentAccess" AS ENUM ('FREE');

-- AlterEnum
ALTER TYPE "SeriesType" ADD VALUE 'DRAMA';

-- AlterTable
ALTER TABLE "media_files" ADD COLUMN "thumbnail_poster_path" TEXT;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN "films_approved_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "series" ADD COLUMN "access" "ContentAccess" NOT NULL DEFAULT 'FREE',
ADD COLUMN "age_rating" "AgeRating",
ADD COLUMN "poster_id" UUID;

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN "access" "ContentAccess" NOT NULL DEFAULT 'FREE',
ADD COLUMN "age_rating" "AgeRating",
ADD COLUMN "awaiting_film_review" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "genre" "ContentGenre" NOT NULL DEFAULT 'MESSAGE',
ADD COLUMN "poster_id" UUID,
ADD COLUMN "rights_attested_at" TIMESTAMP(3),
ADD COLUMN "rights_attested_by_id" UUID;

-- CreateIndex
CREATE INDEX "teachings_genre_idx" ON "teachings"("genre");

-- AddForeignKey
ALTER TABLE "series" ADD CONSTRAINT "series_poster_id_fkey" FOREIGN KEY ("poster_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teachings" ADD CONSTRAINT "teachings_poster_id_fkey" FOREIGN KEY ("poster_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Avancement d'écoute des fidèles connectés (reprise de lecture, historique « Récents »)
-- CreateTable
CREATE TABLE "playback_progress" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "position_sec" INTEGER NOT NULL DEFAULT 0,
    "duration_sec" INTEGER,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "playback_progress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "playback_progress_user_id_updated_at_idx" ON "playback_progress"("user_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "playback_progress_user_id_teaching_id_key" ON "playback_progress"("user_id", "teaching_id");

-- AddForeignKey
ALTER TABLE "playback_progress" ADD CONSTRAINT "playback_progress_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "playback_progress" ADD CONSTRAINT "playback_progress_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


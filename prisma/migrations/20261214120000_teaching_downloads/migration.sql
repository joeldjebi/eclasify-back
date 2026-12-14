-- CreateTable
CREATE TABLE "teaching_downloads" (
    "id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "user_id" UUID,
    "downloader_key" VARCHAR(80) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teaching_downloads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "teaching_downloads_created_at_idx" ON "teaching_downloads"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "teaching_downloads_teaching_id_downloader_key_key" ON "teaching_downloads"("teaching_id", "downloader_key");

-- AddForeignKey
ALTER TABLE "teaching_downloads" ADD CONSTRAINT "teaching_downloads_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teaching_downloads" ADD CONSTRAINT "teaching_downloads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


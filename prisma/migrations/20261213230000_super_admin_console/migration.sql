-- AlterTable
ALTER TABLE "organization_documents" ADD COLUMN     "reviewed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN     "admin_hidden_at" TIMESTAMP(3),
ADD COLUMN     "admin_hidden_reason" VARCHAR(500),
ADD COLUMN     "hidden_by_admin" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "featured_teachings" (
    "teaching_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "featured_teachings_pkey" PRIMARY KEY ("teaching_id")
);

-- CreateTable
CREATE TABLE "featured_collections" (
    "id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "slug" TEXT NOT NULL,
    "description" VARCHAR(500),
    "cover_id" UUID,
    "position" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "active_from" TIMESTAMP(3),
    "active_to" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "featured_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "featured_collection_items" (
    "collection_id" UUID NOT NULL,
    "teaching_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "featured_collection_items_pkey" PRIMARY KEY ("collection_id","teaching_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "featured_collections_slug_key" ON "featured_collections"("slug");

-- CreateIndex
CREATE INDEX "featured_collections_position_idx" ON "featured_collections"("position");

-- CreateIndex
CREATE INDEX "featured_collection_items_teaching_id_idx" ON "featured_collection_items"("teaching_id");

-- CreateIndex
CREATE INDEX "organization_documents_organization_id_idx" ON "organization_documents"("organization_id");

-- AddForeignKey
ALTER TABLE "featured_teachings" ADD CONSTRAINT "featured_teachings_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_collections" ADD CONSTRAINT "featured_collections_cover_id_fkey" FOREIGN KEY ("cover_id") REFERENCES "media_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_collection_items" ADD CONSTRAINT "featured_collection_items_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "featured_collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_collection_items" ADD CONSTRAINT "featured_collection_items_teaching_id_fkey" FOREIGN KEY ("teaching_id") REFERENCES "teachings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


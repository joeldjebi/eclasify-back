-- Import d'enseignements existants : podcast (flux RSS, propriété vérifiée par un code) et liste de liens
-- CreateEnum
CREATE TYPE "ImportSourceKind" AS ENUM ('RSS', 'LINKS');

-- CreateEnum
CREATE TYPE "ImportItemStatus" AS ENUM ('PENDING', 'IMPORTING', 'DONE', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "import_sources" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "kind" "ImportSourceKind" NOT NULL,
    "url" VARCHAR(1000),
    "title" VARCHAR(300),
    "image_url" VARCHAR(1000),
    "verification_code" VARCHAR(40) NOT NULL,
    "verified_at" TIMESTAMP(3),
    "auto_sync" BOOLEAN NOT NULL DEFAULT true,
    "language" VARCHAR(5) NOT NULL DEFAULT 'fr',
    "last_sync_at" TIMESTAMP(3),
    "last_error" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "import_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_items" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "external_id" VARCHAR(1000) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "description" TEXT,
    "preached_on" DATE,
    "media_url" VARCHAR(2000),
    "cover_url" VARCHAR(2000),
    "status" "ImportItemStatus" NOT NULL DEFAULT 'PENDING',
    "error" VARCHAR(500),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "teaching_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "import_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_sources_is_active_verified_at_idx" ON "import_sources"("is_active", "verified_at");

-- CreateIndex
CREATE UNIQUE INDEX "import_sources_branch_id_url_key" ON "import_sources"("branch_id", "url");

-- CreateIndex
CREATE INDEX "import_items_status_created_at_idx" ON "import_items"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "import_items_source_id_external_id_key" ON "import_items"("source_id", "external_id");

-- AddForeignKey
ALTER TABLE "import_sources" ADD CONSTRAINT "import_sources_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_sources" ADD CONSTRAINT "import_sources_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_sources" ADD CONSTRAINT "import_sources_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_items" ADD CONSTRAINT "import_items_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "import_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;


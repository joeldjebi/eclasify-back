-- Témoignages d'exaucement (liés à une demande de prière), rattachement aux intercesseurs, signalements

CREATE TABLE "prayer_testimonies" (
    "id" UUID NOT NULL,
    "request_id" UUID,
    "user_id" UUID NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "thanks_note" VARCHAR(280),
    "public_consent" BOOLEAN NOT NULL DEFAULT false,
    "status" "TestimonyStatus" NOT NULL DEFAULT 'PENDING',
    "rejection_reason" VARCHAR(500),
    "moderated_by_id" UUID,
    "moderated_at" TIMESTAMP(3),
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "hidden_by_admin" BOOLEAN NOT NULL DEFAULT false,
    "hidden_reason" VARCHAR(500),
    "hidden_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prayer_testimonies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "prayer_testimony_intercessors" (
    "testimony_id" UUID NOT NULL,
    "intercessor_id" UUID NOT NULL,

    CONSTRAINT "prayer_testimony_intercessors_pkey" PRIMARY KEY ("testimony_id","intercessor_id")
);

CREATE TABLE "prayer_testimony_reports" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "testimony_id" UUID NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "prayer_testimony_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prayer_testimonies_request_id_key" ON "prayer_testimonies"("request_id");
CREATE INDEX "prayer_testimonies_public_consent_status_is_hidden_created__idx" ON "prayer_testimonies"("public_consent", "status", "is_hidden", "created_at");
CREATE INDEX "prayer_testimonies_user_id_idx" ON "prayer_testimonies"("user_id");
CREATE INDEX "prayer_testimony_intercessors_intercessor_id_idx" ON "prayer_testimony_intercessors"("intercessor_id");
CREATE UNIQUE INDEX "prayer_testimony_reports_user_id_testimony_id_key" ON "prayer_testimony_reports"("user_id", "testimony_id");
CREATE INDEX "prayer_testimony_reports_testimony_id_resolved_at_idx" ON "prayer_testimony_reports"("testimony_id", "resolved_at");

-- La demande purgée laisse le témoignage (request_id NULL) ; la suppression d'un compte l'emporte
ALTER TABLE "prayer_testimonies" ADD CONSTRAINT "prayer_testimonies_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "prayer_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "prayer_testimonies" ADD CONSTRAINT "prayer_testimonies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prayer_testimonies" ADD CONSTRAINT "prayer_testimonies_moderated_by_id_fkey" FOREIGN KEY ("moderated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "prayer_testimony_intercessors" ADD CONSTRAINT "prayer_testimony_intercessors_testimony_id_fkey" FOREIGN KEY ("testimony_id") REFERENCES "prayer_testimonies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prayer_testimony_intercessors" ADD CONSTRAINT "prayer_testimony_intercessors_intercessor_id_fkey" FOREIGN KEY ("intercessor_id") REFERENCES "intercessor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prayer_testimony_reports" ADD CONSTRAINT "prayer_testimony_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prayer_testimony_reports" ADD CONSTRAINT "prayer_testimony_reports_testimony_id_fkey" FOREIGN KEY ("testimony_id") REFERENCES "prayer_testimonies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

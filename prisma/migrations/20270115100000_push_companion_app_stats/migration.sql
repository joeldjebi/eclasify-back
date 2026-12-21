-- Suggestions programmées par l'app mobile : compteurs anonymes par jour, type et plateforme
CREATE TABLE "push_companion_app_stats" (
    "id" UUID NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "type" VARCHAR(20) NOT NULL,
    "platform" VARCHAR(10) NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "opened" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_companion_app_stats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "push_companion_app_stats_day_type_platform_key" ON "push_companion_app_stats"("day", "type", "platform");

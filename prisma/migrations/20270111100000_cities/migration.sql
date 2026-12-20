-- Villes par pays (gérées par le Super Admin) : listes déroulantes « Ville » de l'app et du site
-- CreateTable
CREATE TABLE "cities" (
    "id" UUID NOT NULL,
    "country_id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 100,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cities_country_id_name_key" ON "cities"("country_id", "name");

-- CreateIndex
CREATE INDEX "cities_country_id_is_active_sort_order_idx" ON "cities"("country_id", "is_active", "sort_order");

-- AddForeignKey
ALTER TABLE "cities" ADD CONSTRAINT "cities_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Villes de départ en Côte d'Ivoire (le Super Admin pourra en ajouter, renommer ou retirer) :
-- Abidjan en tête, puis les grandes villes, puis les autres par ordre alphabétique
INSERT INTO "cities" ("id", "country_id", "name", "sort_order", "updated_at")
SELECT gen_random_uuid(), c."id", v."name", v."sort_order", CURRENT_TIMESTAMP
FROM "countries" c
CROSS JOIN (VALUES
  ('Abidjan', 10), ('Bouaké', 20), ('Yamoussoukro', 30), ('Daloa', 40), ('San-Pédro', 50),
  ('Korhogo', 60), ('Man', 70), ('Gagnoa', 80),
  ('Abengourou', 100), ('Aboisso', 100), ('Adzopé', 100), ('Agboville', 100), ('Anyama', 100),
  ('Biankouma', 100), ('Bingerville', 100), ('Bondoukou', 100), ('Bongouanou', 100), ('Bouaflé', 100),
  ('Boundiali', 100), ('Dabou', 100), ('Danané', 100), ('Daoukro', 100), ('Dimbokro', 100),
  ('Divo', 100), ('Duékoué', 100), ('Ferkessédougou', 100), ('Grand-Bassam', 100), ('Guiglo', 100),
  ('Issia', 100), ('Jacqueville', 100), ('Katiola', 100), ('Lakota', 100), ('Mankono', 100),
  ('Odienné', 100), ('Oumé', 100), ('Sassandra', 100), ('Séguéla', 100), ('Sinfra', 100),
  ('Soubré', 100), ('Tabou', 100), ('Tiassalé', 100), ('Touba', 100), ('Toumodi', 100),
  ('Vavoua', 100), ('Zuénoula', 100)
) AS v("name", "sort_order")
WHERE c."iso2" = 'CI';

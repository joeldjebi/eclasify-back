-- France : deuxième pays d'Eclesify (euro, +33, Europe/Paris), activé.
-- Idempotent : rien n'est modifié si le Super Admin a déjà créé la France (ON CONFLICT DO NOTHING).
-- Paiement : FineoPay encaisse en XOF ; tant qu'aucun agrégateur en euros n'est branché
-- (FINEOPAY_CURRENCIES), un paiement vers une église française est refusé proprement
-- (« Le paiement en ligne n'est pas encore disponible dans ce pays. »), jamais débité en XOF.

INSERT INTO "countries" (
  "id", "iso2", "iso3", "name", "name_en", "phone_code", "phone_length",
  "currency_code", "currency_symbol", "currency_decimals", "timezone", "default_locale", "flag",
  "help_lines", "suggested_amounts", "min_amount", "max_amount", "min_withdrawal_amount",
  "is_active", "updated_at"
) VALUES (
  gen_random_uuid(), 'FR', 'FRA', 'France', 'France', '+33', 9,
  'EUR', '€', 2, 'Europe/Paris', 'fr', '🇫🇷',
  '[{"label":"Prévention du suicide (24 h/24, gratuit)","labelEn":"Suicide prevention (24/7, free)","phone":"3114"},
    {"label":"SOS Amitié (écoute 24 h/24)","labelEn":"SOS Amitié (listening line, 24/7)","phone":"09 72 39 40 50"},
    {"label":"Urgences","labelEn":"Emergency","phone":"112"}]'::jsonb,
  ARRAY[5, 10, 20, 50]::DECIMAL(18,2)[], 1, 5000, 10,
  true, CURRENT_TIMESTAMP
)
ON CONFLICT ("iso2") DO NOTHING;

-- Moyen de paiement : carte bancaire (le Mobile Money n'existe pas en France)
INSERT INTO "country_payment_methods" ("id", "country_id", "code", "name", "type", "updated_at")
SELECT gen_random_uuid(), c."id", 'CARD', 'Carte bancaire', 'CARD', CURRENT_TIMESTAMP
FROM "countries" c
WHERE c."iso2" = 'FR'
ON CONFLICT ("country_id", "code") DO NOTHING;

-- Villes de départ (le Super Admin pourra en ajouter, renommer ou retirer) :
-- les grandes villes en tête, puis les autres (dont l'Île-de-France) par ordre alphabétique
INSERT INTO "cities" ("id", "country_id", "name", "sort_order", "updated_at")
SELECT gen_random_uuid(), c."id", v."name", v."sort_order", CURRENT_TIMESTAMP
FROM "countries" c
CROSS JOIN (VALUES
  ('Paris', 10), ('Marseille', 20), ('Lyon', 30), ('Toulouse', 40), ('Nice', 50),
  ('Nantes', 60), ('Montpellier', 70), ('Strasbourg', 80), ('Bordeaux', 90), ('Lille', 95),
  ('Aix-en-Provence', 100), ('Amiens', 100), ('Angers', 100), ('Annecy', 100),
  ('Argenteuil', 100), ('Aubervilliers', 100), ('Avignon', 100), ('Besançon', 100),
  ('Bobigny', 100), ('Boulogne-Billancourt', 100), ('Brest', 100), ('Caen', 100),
  ('Cergy', 100), ('Clermont-Ferrand', 100), ('Créteil', 100), ('Dijon', 100),
  ('Évry-Courcouronnes', 100), ('Grenoble', 100), ('Le Havre', 100), ('Le Mans', 100),
  ('Limoges', 100), ('Massy', 100), ('Metz', 100), ('Montreuil', 100), ('Mulhouse', 100),
  ('Nancy', 100), ('Nanterre', 100), ('Nîmes', 100), ('Orléans', 100), ('Perpignan', 100),
  ('Poitiers', 100), ('Reims', 100), ('Rennes', 100), ('Rouen', 100), ('Saint-Denis', 100),
  ('Saint-Étienne', 100), ('Sarcelles', 100), ('Toulon', 100), ('Tours', 100),
  ('Villeurbanne', 100), ('Vitry-sur-Seine', 100)
) AS v("name", "sort_order")
WHERE c."iso2" = 'FR'
ON CONFLICT ("country_id", "name") DO NOTHING;

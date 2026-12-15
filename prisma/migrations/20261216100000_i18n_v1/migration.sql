-- V1 bilingue FR/EN : langue du fidèle, langue des contenus, traductions anglaises des données de référence

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "name_en" TEXT;

-- AlterTable
ALTER TABLE "life_needs" ADD COLUMN     "label_en" TEXT,
ADD COLUMN     "short_label_en" TEXT;

-- AlterTable
ALTER TABLE "series" ADD COLUMN     "language" VARCHAR(5) NOT NULL DEFAULT 'fr';

-- AlterTable
ALTER TABLE "teachings" ADD COLUMN     "language" VARCHAR(5) NOT NULL DEFAULT 'fr';

-- AlterTable
ALTER TABLE "themes" ADD COLUMN     "name_en" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "locale" VARCHAR(5);


-- Traductions anglaises des thèmes (repli sur le français si vide)
UPDATE "themes" SET "name_en" = 'Faith' WHERE "slug" = 'foi';
UPDATE "themes" SET "name_en" = 'Prayer' WHERE "slug" = 'priere';
UPDATE "themes" SET "name_en" = 'Family & Marriage' WHERE "slug" = 'famille-couple';
UPDATE "themes" SET "name_en" = 'Healing & Deliverance' WHERE "slug" = 'guerison-delivrance';
UPDATE "themes" SET "name_en" = 'Finances & Work' WHERE "slug" = 'finances-travail';
UPDATE "themes" SET "name_en" = 'Youth' WHERE "slug" = 'jeunesse';
UPDATE "themes" SET "name_en" = 'Praise & Worship' WHERE "slug" = 'louange-adoration';
UPDATE "themes" SET "name_en" = 'Evangelism' WHERE "slug" = 'evangelisation';
UPDATE "themes" SET "name_en" = 'Holy Spirit' WHERE "slug" = 'saint-esprit';
UPDATE "themes" SET "name_en" = 'Hope & Comfort' WHERE "slug" = 'esperance-consolation';
UPDATE "themes" SET "name_en" = 'Wisdom' WHERE "slug" = 'sagesse';
UPDATE "themes" SET "name_en" = 'Christian Living' WHERE "slug" = 'vie-chretienne';
UPDATE "themes" SET "name_en" = 'Grief & Loss' WHERE "slug" = 'deuil';
UPDATE "themes" SET "name_en" = 'Anxiety & Fear' WHERE "slug" = 'anxiete-peur';
UPDATE "themes" SET "name_en" = 'Doubt & Questions' WHERE "slug" = 'doute-questions';
UPDATE "themes" SET "name_en" = 'Forgiveness' WHERE "slug" = 'pardon';
UPDATE "themes" SET "name_en" = 'New Believer' WHERE "slug" = 'nouveau-croyant';

-- « Pour ce que vous vivez » en anglais
UPDATE "life_needs" SET "label_en" = 'I''m grieving', "short_label_en" = 'Grief' WHERE "slug" = 'deuil';
UPDATE "life_needs" SET "label_en" = 'I''m worried and afraid', "short_label_en" = 'Anxiety' WHERE "slug" = 'anxiete';
UPDATE "life_needs" SET "label_en" = 'My marriage is going through a hard time', "short_label_en" = 'Marriage' WHERE "slug" = 'couple';
UPDATE "life_needs" SET "label_en" = 'I''m struggling financially', "short_label_en" = 'Finances' WHERE "slug" = 'finances';
UPDATE "life_needs" SET "label_en" = 'Illness is affecting me or someone I love', "short_label_en" = 'Illness' WHERE "slug" = 'maladie';
UPDATE "life_needs" SET "label_en" = 'I have doubts and questions', "short_label_en" = 'Doubt' WHERE "slug" = 'doute';
UPDATE "life_needs" SET "label_en" = 'I''m finding it hard to forgive', "short_label_en" = 'Forgiveness' WHERE "slug" = 'pardon';
UPDATE "life_needs" SET "label_en" = 'I just gave my life to Jesus', "short_label_en" = 'New believer' WHERE "slug" = 'nouveau-croyant';
UPDATE "life_needs" SET "label_en" = 'I''m young and looking for my path', "short_label_en" = 'Youth' WHERE "slug" = 'jeunesse';

-- Pays : nom anglais (sans effet pour les pays absents)
UPDATE "countries" SET "name_en" = v.name_en
FROM (VALUES
  ('CI', 'Côte d''Ivoire'),
  ('SN', 'Senegal'),
  ('CM', 'Cameroon'),
  ('BF', 'Burkina Faso'),
  ('ML', 'Mali'),
  ('TG', 'Togo'),
  ('BJ', 'Benin'),
  ('NE', 'Niger'),
  ('GN', 'Guinea'),
  ('GA', 'Gabon'),
  ('CD', 'DR Congo'),
  ('CG', 'Republic of the Congo'),
  ('CF', 'Central African Republic'),
  ('TD', 'Chad'),
  ('RW', 'Rwanda'),
  ('BI', 'Burundi'),
  ('MG', 'Madagascar'),
  ('GH', 'Ghana'),
  ('NG', 'Nigeria'),
  ('LR', 'Liberia'),
  ('SL', 'Sierra Leone'),
  ('KE', 'Kenya'),
  ('ZA', 'South Africa'),
  ('MA', 'Morocco'),
  ('TN', 'Tunisia'),
  ('DZ', 'Algeria'),
  ('HT', 'Haiti'),
  ('FR', 'France'),
  ('BE', 'Belgium'),
  ('CH', 'Switzerland'),
  ('DE', 'Germany'),
  ('IT', 'Italy'),
  ('ES', 'Spain'),
  ('GB', 'United Kingdom'),
  ('CA', 'Canada'),
  ('US', 'United States')
) AS v(iso2, name_en)
WHERE "countries"."iso2" = v.iso2 AND "countries"."name_en" IS NULL;

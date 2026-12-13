# eclasify-back

API d'Eclesify : NestJS 11 · Prisma 7 · PostgreSQL.

Elle sert l'app mobile des fidèles (`eclasify-mobile`, Flutter), le back-office des églises et la console Super Admin (`eclasify-front`, React).

## Prérequis

- Node.js 22+
- PostgreSQL 14+
- ffmpeg (compression des audios) : `brew install ffmpeg`

## Installation

```bash
npm install                 # installe et génère le client Prisma
cp .env.example .env        # puis renseigner la base, les secrets et le Super Admin
createdb eclesify_dev       # base de développement
createdb eclesify_test      # base des tests e2e
npm run prisma:migrate      # appliquer les migrations
npm run prisma:seed         # Côte d'Ivoire + compte Super Admin
npm run start:dev           # http://localhost:3000/api/v1/health
```

Documentation interactive de l'API (Swagger) : http://localhost:3000/api/docs (désactivée en production).

## Authentification

| Public | Méthode | Routes |
|---|---|---|
| App mobile (fidèles) | Téléphone + code OTP | `POST /auth/otp/request`, `POST /auth/otp/verify` |
| Back-office, console Super Admin | E-mail + mot de passe | `POST /auth/register`, `POST /auth/login` |
| Membres d'équipe ajoutés par numéro | Téléphone + code OTP | mêmes routes que le mobile |
| Tous | Session | `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me` |
| Tous | Mon profil | `PATCH /auth/me` (prénom, nom, e-mail), `POST /auth/me/password`, `POST /auth/me/phone/request` puis `/auth/me/phone/verify` |

- Le numéro est envoyé avec le code pays : `{ "country": "CI", "phone": "07 00 00 00 00" }`. L'API le convertit au format international (`+2250700000000`) et vérifie sa longueur selon la table des pays.
- Le compte d'un fidèle est créé à sa première connexion.
- Jeton d'accès JWT (15 min) + refresh token (30 jours), renouvelé et révoqué à chaque usage.
- Mon profil : un compte créé par téléphone peut ajouter un e-mail et un mot de passe, et inversement. Un nouveau numéro doit être confirmé par code. Changer de mot de passe exige l'actuel et ferme les autres sessions.
- Toutes les routes exigent un jeton, sauf celles marquées `@Public()`. Les routes `@SuperAdmin()` sont réservées au Super Admin.

**Code OTP universel `2604`** : activé par `OTP_DEFAULT_CODE` pour le développement et les tests. Aucun SMS n'est alors envoyé et ce code fonctionne pour tous les numéros. L'API **refuse de démarrer** si cette variable est définie avec `NODE_ENV=production`.

Le fournisseur SMS n'est pas encore choisi : `SmsService` écrit les messages dans les logs.

## Routes disponibles

| Route | Accès | Rôle |
|---|---|---|
| `GET /health` | Public | État de l'API et de la base |
| `GET /countries` | Public | Pays actifs et leurs moyens de paiement actifs |
| `GET /countries/:iso2` | Public | Un pays actif (ex : `CI`) |
| `GET, POST /admin/countries` | Super Admin | Lister tous les pays, en créer un |
| `GET, PATCH /admin/countries/:id` | Super Admin | Consulter, modifier, activer / désactiver (`isActive`) |
| `POST /admin/countries/:id/payment-methods` | Super Admin | Ajouter un moyen de paiement |
| `PATCH /admin/countries/:id/payment-methods/:methodId` | Super Admin | Modifier un moyen de paiement |
| `POST /organizations` | Connecté | Inscrire un ministère (crée l'église mère ; le créateur devient ORG_ADMIN) |
| `GET /organizations/mine` | Connecté | Mes organisations et mes rôles |
| `GET, PATCH /organizations/:orgId` | Membre / ORG_ADMIN | Consulter / modifier (validation des contenus, mode financier) |
| `GET, POST /organizations/:orgId/branches` | Membre / ORG_ADMIN | Branches accessibles (à plat, `parentId` donne l'arbre) / créer une branche |
| `GET, PATCH /branches/:branchId` | Membre / ORG_ADMIN | Consulter / renommer, déplacer, désactiver, réactiver |
| `GET, POST /branches/:branchId/members` | ORG_ADMIN, BRANCH_ADMIN | Équipe de la branche / ajouter un membre par son numéro |
| `DELETE /branches/:branchId/members/:roleId` | ORG_ADMIN, BRANCH_ADMIN | Retirer un rôle |
| `GET /admin/organizations` | Super Admin | Liste filtrable (`status`, `country`, `search`, `page`, `limit`) |
| `GET /admin/organizations/:id` | Super Admin | Détail : branches, administrateurs, documents |
| `PATCH /admin/organizations/:id/verification` | Super Admin | Vérifier, refuser ou suspendre (motif obligatoire pour refus et suspension) |

| `POST /branches/:branchId/media` | Prédicateur, responsables | Envoyer un fichier (multipart : `file`, `kind` = AUDIO, IMAGE ou DOCUMENT) |
| `GET /media/:id` | Membre | Suivre le traitement (PROCESSING, READY, FAILED) |
| `GET, POST /branches/:branchId/series` | Membre / responsables | Séries et podcasts de la branche |
| `PATCH /series/:id` | Responsables | Modifier une série |
| `GET, POST /branches/:branchId/teachings` | Membre / prédicateur, responsables | Enseignements de la branche (filtre `status`) / créer un brouillon |
| `GET, PATCH /teachings/:id` | Membre / prédicateur, responsables | Détail avec statistiques d'écoute / modifier |
| `POST /teachings/:id/publish` | Prédicateur, responsables | Publier maintenant ou à une date (`scheduledAt`), ou soumettre à validation |
| `GET /organizations/:orgId/teachings/pending` | ORG_ADMIN | Enseignements en attente de validation |
| `GET /organizations/:orgId/dashboard?days=7\|30\|90` | Membre | Tableau de bord : enseignements par statut, écoutes par jour, les plus écoutés, dernières modifications (limité aux branches accessibles) |
| `POST /teachings/:id/approve`, `/reject`, `/archive` | ORG_ADMIN / prédicateur, responsables | Valider, refuser avec motif, archiver |
| `GET /catalog/organizations`, `/catalog/organizations/:slug` | Public | Ministères vérifiés, page d'un ministère |
| `GET /catalog/teachings`, `/catalog/teachings/:id` | Public | Enseignements publiés ; le détail donne le lien d'écoute (`streamUrl`) |
| `GET /catalog/series/:id` | Public | Une série et ses épisodes |
| `POST /catalog/teachings/:id/listens` | Public (compte facultatif) | Enregistrer une écoute |

### Contenus

- **Fichiers acceptés** : audio jusqu'à 300 Mo (MP3, M4A, AAC, WAV, OGG, WebM, FLAC), vidéo jusqu'à 1 Go (MP4, MOV, WebM, MKV), image jusqu'à 5 Mo (JPEG, PNG, WebP), document jusqu'à 10 Mo (PDF, JPEG, PNG). La signature binaire des images et PDF est vérifiée.
- **Traitement audio** : ffmpeg crée une version mono AAC 64 kbps (`stream.m4a`) pour l'écoute mobile, et ffprobe mesure la durée.
- **Traitement vidéo** : MP4 H.264, 480 lignes au plus (`video.mp4`, lecture progressive), plus la piste audio seule (`stream.m4a`) pour l'écoute « audio seul » et sur écran verrouillé. Une prédication peut être audio ou vidéo ; le catalogue renvoie `mediaKind`, `videoUrl` et `streamUrl`. La file est en mémoire, un fichier à la fois, et reprend au redémarrage. Elle passera à BullMQ + Redis.
- **Pochettes (images d'illustration)** : chaque enseignement et chaque série renvoient `coverUrl` (carrée 1000×1000 : audio, séries, mini-lecteur, écran verrouillé), `coverWideUrl` (16:9 1280×720 : vidéos ; `null` si seule une image carrée existe, ex. logo) et `coverSource` (`teaching`, `series`, `video`, `logo` ou `null` = couverture générée par l'app). Ordre de secours, calculé par l'API (catalogue et back-office) : image de l'enseignement → image de sa série → image extraite de la vidéo → logo du ministère → aucune. Série : son image → image du premier épisode vidéo → logo. Une vidéo traitée reçoit une image extraite vers 10 % de sa durée (filtre `thumbnail` de ffmpeg, qui écarte les images noires) ; une image choisie comme couverture reçoit ses versions carrée et 16:9 (recadrage au centre, JPEG, EXIF retiré, original conservé). Rattrapage des fichiers plus anciens : `npm run media:thumbnails`.
- **Cycle de vie** : `DRAFT` → `PENDING_APPROVAL` (si l'église mère exige une validation et que l'auteur n'est pas ORG_ADMIN) → `PUBLISHED` → `ARCHIVED`. Un refus renvoie en `DRAFT` avec un motif (`reviewNote`).
- **Conditions de publication** : ministère vérifié, branche active, audio traité (`READY`).
- **Visible dans le catalogue** : publié, date de publication passée (programmation possible), branche active, ministère vérifié.
- Le prédicateur modifie ses propres enseignements ; les responsables de la branche modifient tous ceux de la branche et peuvent publier au nom d'un prédicateur.

### Stockage des fichiers

| `STORAGE_DRIVER` | Usage | Lecture |
|---|---|---|
| `local` | Développement, tests | Fichiers dans `STORAGE_LOCAL_PATH`, servis par l'API via des liens signés qui expirent (`/api/v1/files/...`), avec prise en charge des requêtes partielles (Range) |
| `s3` | Développement partagé, staging, production : **Wasabi** (retenu), ou AWS S3, Cloudflare R2, MinIO | Bucket privé, liens présignés, fichiers rangés sous `S3_KEY_PREFIX/`. Testé contre Wasabi (envoi, lecture, lecture partielle, téléchargement, suppression). |

Les liens d'écoute et d'image expirent après `MEDIA_URL_TTL_MINUTES` (6 h par défaut). Les tests e2e utilisent toujours le stockage local.

### Sécurité HTTP

- **CORS** : seules les origines de `CORS_ORIGINS` (le back-office) peuvent appeler l'API depuis un navigateur ; `*` est refusé en production. L'app mobile n'est pas concernée.
- **En-têtes de sécurité** (helmet) : HSTS, `nosniff`, protection contre l'intégration dans un cadre, `X-Powered-By` retiré.
- **Identifiant de requête** : chaque réponse porte `X-Request-Id` (repris s'il est fourni par le client) ; une ligne de journal par requête avec méthode, chemin, statut, durée et identifiant.
- **`TRUST_PROXY`** : à régler derrière un répartiteur de charge pour que la limitation des tentatives voie la vraie adresse IP.
- Liste de contrôle complète : `docs/09-robustesse-et-securite.md`.

### Règles d'accès par branche

- Un rôle tenu sur une branche s'applique à cette branche **et à toutes ses sous-branches**.
- `ORG_ADMIN` s'attribue uniquement sur l'église mère : il couvre toute l'organisation. Seul un ORG_ADMIN peut nommer ou retirer un ORG_ADMIN, et le dernier ne peut pas être retiré.
- Créer, déplacer ou désactiver une branche, et modifier l'organisation : ORG_ADMIN.
- Gérer l'équipe d'une branche : ORG_ADMIN ou BRANCH_ADMIN de la branche (ou d'une branche parente).
- L'église mère ne peut être ni déplacée ni désactivée. Une branche ne peut pas être placée sous sa propre sous-branche. Une branche avec des sous-branches actives ne peut pas être désactivée.
- Le contrôle est centralisé dans `AccessService` (`src/access/`).

Toutes les routes sont préfixées par `/api/v1`, sauf la page publique des liens de partage `/s/:code`. Les montants (`Decimal`) sont renvoyés en chaînes de caractères (`"1000"`) pour ne perdre aucune précision. Les actions du Super Admin sont tracées dans `audit_logs`.

## Engagement et classements

- **Écoute qualifiée** : position ≥ 25 % de la durée (plancher 30 s) ou ≥ 10 min ; une par compte (sinon appareil `deviceId`, sinon empreinte IP), par enseignement et par jour. Envoyée par `PUT /me/progress/:id` (connecté), `POST /catalog/teachings/:id/listens` (`positionSec`, `deviceId`) ou `POST /catalog/teachings/:id/listens/qualify`.
- **Partage** : `POST /catalog/teachings/:id/shares` renvoie un code court et `PUBLIC_SHARE_BASE_URL/<code>` (par défaut `PUBLIC_API_URL/s/<code>`). La page `/s/:code` porte les balises Open Graph et ouvre l'app (`APP_DEEP_LINK_BASE/t/<id>`). Une ouverture compte une fois par visiteur et par jour, jamais celle de l'auteur ni des robots d'aperçu.
- **Classements** (`GET /catalog/rankings`) : tendances = auditeurs qualifiés + 3 × J'aime + 5 × partages ouverts ; en progression = (auditeurs − période précédente) / (période précédente + 3), au moins 3 auditeurs. L'équipe (tout rôle de branche) de l'église qui publie est exclue. Cache mémoire `RANKINGS_CACHE_TTL_SEC` (300 s).
- Aucune adresse IP ni identifiant d'appareil n'est stocké en clair (HMAC, clé `ANALYTICS_HASH_SECRET` ou dérivée de `JWT_ACCESS_SECRET`).

## Scripts

| Commande | Rôle |
|---|---|
| `npm run start:dev` | Lancer l'API en mode développement (rechargement auto) |
| `npm run build` | Compiler |
| `npm run lint` | Vérifier le code |
| `npm run test` | Tests unitaires |
| `npm run test:e2e` | Tests de bout en bout, sur la base `eclesify_test` (migrations et seed appliqués automatiquement) |
| `npm run prisma:migrate` | Créer et appliquer une migration après modification du schéma |
| `npm run prisma:generate` | Régénérer le client Prisma |
| `npm run prisma:seed` | Charger les données de départ (rejouable sans doublon) |
| `npm run prisma:studio` | Explorer la base dans le navigateur |
| `npm run prisma:deploy` | Appliquer les migrations en staging / production |
| `npm run media:thumbnails` | Créer les pochettes manquantes (miniatures des vidéos déjà traitées, versions recadrées des couvertures) ; local ou S3, relançable sans risque |

## Organisation

```
prisma/
  schema.prisma      Modèle de données (V1)
  migrations/        Migrations SQL versionnées
  seed.ts            Données de départ : Côte d'Ivoire + moyens de paiement, thèmes de besoin, Super Admin
prisma.config.ts     Configuration Prisma (connexion, seed)
src/
  app.module.ts      Module racine
  app.setup.ts       Préfixe /api/v1, CORS, validation, erreurs, Swagger
  config/            Validation des variables d'environnement
  common/            Décorateurs (@Public, @SuperAdmin, @CurrentUser), filtre d'erreurs Prisma, journal d'activité
  prisma/            PrismaService global
  health/            GET /api/v1/health
  auth/              OTP, connexion e-mail, jetons, garde d'accès
  countries/         Pays et moyens de paiement (public + Super Admin)
  users/             Numéros de téléphone (format international), création de comptes
  access/            Contrôle d'accès par branche (requêtes récursives sur l'arbre)
  organizations/     Organisations, branches, équipes, vérification par le Super Admin
  storage/           Stockage des fichiers (local ou S3), liens signés
  media/             Envoi des fichiers, contrôle des formats, traitement audio (ffmpeg)
  teachings/         Enseignements, séries, validation, catalogue public
  playback/          Reprise de lecture et historique (PUT /me/progress compte aussi les écoutes qualifiées)
  engagement/        Écoutes qualifiées, empreintes IP/appareil, indicateurs SQL (hors équipe de l'église)
  social/            J'aime, partages suivis (/s/:code), abonnements, pages Pasteur, classements
  themes/            Thèmes de besoin (catalogue + Super Admin)
  generated/prisma/  Client Prisma généré (non versionné)
```

Chaque module produit (countries, organizations, branches, teachings, payments, wallets…) sera un module NestJS dans `src/`.

## Conventions

- Tables et colonnes en `snake_case` en base, champs en `camelCase` dans le code (`@map` / `@@map`).
- Identifiants en UUID.
- Montants en `Decimal(18, 2)`, jamais en `float`.
- Registre financier (`ledger_entries`) en écriture seule : le solde d'un portefeuille est la somme de ses écritures.
- Ne jamais modifier une migration déjà appliquée en staging ou production : en créer une nouvelle.

## Données de démonstration

`scripts/seed-demo.ts` crée, en passant par l'API, 5 églises fictives (pasteurs connectés par code, ministères vérifiés) avec chacune une prédication audio et une vidéo, et des séries :

```bash
npx tsx scripts/seed-demo.ts <dossier> [http://localhost:3000/api/v1]
```

Le dossier contient `audio_1.mp3` … `audio_5.mp3` et `video_1.mp4` … `video_5.mp4`. Contenus utilisés pour la démo, tous du domaine public : lectures LibriVox (Bible Louis Segond 1910, L'Imitation de Jésus-Christ) et extraits du film « From the Manger to the Cross » (1912). Rejouable : une église déjà présente est ignorée.

## Documentation fonctionnelle

Voir le dossier `docs/` du projet (vision, rôles, branches, paiements, architecture, étapes).

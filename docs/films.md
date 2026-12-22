# Films, documentaires et dramas (V1)

Les **ministères** (organisations de type `CHURCH`, jamais les chaînes de serviteurs) publient des vidéos de fiction ou
de faits réels à côté de leurs messages. Pas de nouveau modèle : un film ou un documentaire est un enseignement vidéo avec
un **genre** ; un drama est une série de type `DRAMA` dont les épisodes ont le genre `DRAMA`.

## Données

| Champ | Où | Rôle |
| --- | --- | --- |
| `genre` (`MESSAGE`, `FILM`, `DOCUMENTARY`, `DRAMA`) | `teachings` | `MESSAGE` par défaut ; index `teachings_genre_idx` |
| `ageRating` (`ALL`, `AGE_12`, `AGE_16`) | `teachings`, `series` | âge conseillé, obligatoire pour publier un titre non `MESSAGE` |
| `posterId` → `media_files` | `teachings`, `series` | affiche verticale 2:3, facultative |
| `access` (`FREE`) | `teachings`, `series` | V1 : gratuit seulement (voir « Plus tard ») |
| `rightsAttestedAt`, `rightsAttestedById` | `teachings` | attestation des droits de diffusion (date, auteur) |
| `awaitingFilmReview` | `teachings` | publié mais caché jusqu'à la validation du Super Admin |
| `filmsApprovedAt` | `organizations` | premier film du ministère validé : les suivants paraissent directement |
| `thumbnailPosterPath` | `media_files` | variante 800 × 1200 (`thumbnail-poster.jpg`) générée par ffmpeg |
| `type = DRAMA` | `series` | drama (série vidéo de fiction) |

Migration : `20270121100000_films`.

## Règles

- **Genre** (`filmFields`) : un épisode d'une série `DRAMA` prend toujours le genre `DRAMA` ; `DRAMA` hors d'un drama est
  refusé (400 « Un épisode de drama doit appartenir à un drama. ») ; un épisode retiré de son drama redevient `MESSAGE`.
  Un genre autre que `MESSAGE`, et une série `DRAMA`, sont réservés aux ministères (400 sinon).
- **Publication** (`checkPublishable`) d'un titre non `MESSAGE` : vidéo (fichier `VIDEO` ou YouTube), âge conseillé,
  droits attestés ; un épisode `DRAMA` doit être dans un drama.
- **Attestation** : `rightsAttested: true` enregistre la date et l'auteur, `false` les efface. Le back-office ne l'envoie
  que lorsqu'elle change.
- **Affiche** : image de la médiathèque (`kind = IMAGE`) ; la variante 2:3 est créée à l'enregistrement
  (`CoverImageService.ensurePoster`). `posterUrl` (lien signé) est celle du titre, sinon celle de son drama, sinon null :
  les applications recadrent alors la pochette.
- **Premier film** : à la publication (ou à l'approbation interne) d'un titre non `MESSAGE` d'un ministère sans
  `filmsApprovedAt`, `awaitingFilmReview = true`. `visibleTeaching()` l'exclut : invisible dans le catalogue (404 sur sa
  fiche), les classements et les partages.

## API

- `GET /catalog/teachings?genre=FILM|DOCUMENTARY|DRAMA|MESSAGE` : filtre par genre. Les fiches publiques portent
  `genre`, `ageRating`, `access`, `posterUrl`.
- `GET /catalog/series?type=DRAMA` (`organizationId`, `language`, `seed`, pagination) : séries visibles ayant au moins un
  épisode visible, avec `episodeCount`, `branch.organization`, `posterUrl`, pochettes.
- `GET /catalog/series/:id` : `ageRating`, `access`, `posterUrl` en plus.
- Back-office : `genre`, `ageRating`, `posterId`, `access`, `rightsAttested` à la création et à la modification d'un
  enseignement ; `ageRating`, `posterId`, `access` sur une série ; filtre `genre` sur la liste d'une branche.
- Super Admin : `GET /admin/teachings?filmReview=true` (file d'attente) et `genre=…` ;
  `POST /admin/teachings/:id/film-review/approve` (renseigne `filmsApprovedAt` et libère **tous** les titres en attente
  du ministère, audit `teaching.film_approve`) ; `POST /admin/teachings/:id/film-review/reject` `{ note }` (3 à 500
  caractères : retour en brouillon avec le motif, audit `teaching.film_reject`). 400 si rien n'attend.
  Motif d'invisibilité `FILM_REVIEW` dans la fiche admin.

## Applications

- **Back-office** : cartes « Un film », « Un documentaire », « Un épisode de drama » (ministères) dans l'assistant et la
  fiche ; bloc « Film, documentaire ou drama » (âge, affiche, accès « Gratuit » — payant et abonnement annoncés
  « bientôt » —, case des droits). Type « Drama » dans la page Séries (âge et affiche). Statut « En vérification ».
- **Console SA** : filtre « Premiers films à valider », filtre par genre, boutons « Valider le film » / « Refuser » dans
  la fiche.
- **Mobile** : puces Films, Documentaires, Dramas sur l'accueil (seulement s'il y a du contenu ; grille d'affiches),
  rangée « Films et séries » sur l'accueil (cachée avec la puce Audio) et dans Explorer, badge d'âge (12+, 16+),
  genre et âge dans le lecteur vidéo et l'en-tête d'un drama.
- **Site web** : genre et âge conseillé dans la description d'une fiche ; « Drama » comme type de série.

## Plus tard (non codé)

Chaque ministère choisira l'accès de ses titres : payant à l'unité, abonnement au ministère, etc. `ContentAccess` n'a
aujourd'hui que `FREE` ; ajouter une valeur, son paiement (`payments`) et le contrôle d'accès à la lecture
(`catalog` : liens de lecture) sans toucher au reste.

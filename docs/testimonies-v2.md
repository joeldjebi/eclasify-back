# Témoignages V2 : contrat pour les clients (app mobile, site web, back-office)

Les témoignages passent de « un texte libre » à trois formats : **écrit**, **note vocale** (2 min) et
**vidéo verticale** (90 s). Le droit de témoigner dépend maintenant du **temps réellement écouté** (80 %),
vérifié par le serveur. Tout est **rétrocompatible** : les champs et routes existants ne changent pas, les
nouveaux champs sont additifs, et un ancien client qui n'envoie rien de nouveau continue de fonctionner
(il ne peut simplement plus créer de témoignage sans avoir écouté 80 % du message, voir §2).

Préfixe de toutes les routes : `/api/v1`. Authentification : `Authorization: Bearer <accessToken>`
(sauf mention « public »). Langue des messages d'erreur : `?lang=en`, `Accept-Language: en` ou langue du
compte ; les réponses d'erreur ont la forme habituelle `{ statusCode, error, message, errorCode, requestId }`.

## 1. Règles en résumé

| Règle | Détail |
|---|---|
| Écoute minimale | **80 %** de la durée du message **réellement écoutée** (cumul d'intervalles écoutés, sans les sauts, plafonné à la durée). Une position « à la fin » ne suffit pas. |
| Série / podcast | Débloqué dès qu'**un** épisode de la série est écouté à 80 %. Le témoignage est rattaché à la **série** (`seriesId`) et à l'**épisode** (`teachingId`). |
| « J'étais présent au culte » | `attendedService: true` débloque sans les 80 %. Le témoignage porte la mention **Présent au culte** (visible par l'église seulement). La **validation par l'église reste obligatoire**, comme pour tout témoignage. |
| Écoute hors ligne | Comptée quand elle est synchronisée plus tard (voir §3), à condition d'envoyer `updatedAt` (date de l'écoute sur l'appareil) avec `listenedSec`. |
| Formats | `TEXT` (20 à 500 caractères), `VOICE` (note vocale **≤ 120 s**), `VIDEO` (vidéo verticale **≤ 90 s**). |
| Consentement | Voix et vidéo : `consentMedia: true` **obligatoire** (« Ma voix / mon visage pourra être vu(e) par les fidèles si l'église publie mon témoignage »). Le serveur enregistre la date (`mediaConsentAt`). |
| Anonymat | **Interdit** pour la voix et la vidéo : l'API refuse `anonymous: true` (400). L'écrit reste possible en anonyme. |
| Équipe de l'église | Ne peut pas témoigner sur les messages de son église (403, comme avant). Son « m'a aidé » reste possible. |
| Relecture | Tout témoignage (écrit, voix, vidéo, présent au culte) est `PENDING` jusqu'à validation par l'église. |
| Relance « Ce message vous a parlé ? » | **Une seule fois par message et par fidèle**, mémorisée **côté client** (voir §7). Aucune route serveur. |

## 2. Droit de témoigner : routes d'éligibilité

### `GET /teachings/:id/testimony-eligibility`  (connexion requise)

```json
{
  "eligible": false,
  "listenedPercent": 50,
  "requiredPercent": 80,
  "reason": "NOT_ENOUGH_LISTENED",
  "hasTestimony": false,
  "canClaimAttendance": true
}
```

- `reason` : `ELIGIBLE` | `NOT_ENOUGH_LISTENED` | `STAFF` (membre de l'équipe de l'église : jamais éligible).
- `listenedPercent` : part réellement écoutée, entier 0 à 100 (arrondi par défaut). « Encore X % à écouter » =
  `requiredPercent - listenedPercent`.
- `hasTestimony` : le fidèle a déjà un témoignage sur ce message (il peut le modifier sans nouveau seuil).
- `canClaimAttendance` : vrai si « J'étais présent au culte » peut débloquer (`NOT_ENOUGH_LISTENED`).
- 404 si le message n'est pas visible dans le catalogue.

### `GET /series/:id/testimony-eligibility`  (connexion requise)

Même objet, plus l'épisode retenu (le plus écouté en proportion) :

```json
{
  "eligible": true, "listenedPercent": 83, "requiredPercent": 80, "reason": "ELIGIBLE",
  "hasTestimony": false, "canClaimAttendance": false,
  "episode": { "id": "…", "title": "Épisode 2", "episodeNumber": 2, "listenedPercent": 83 }
}
```

`listenedPercent` est celui du **meilleur épisode** ; `episode` vaut `null` si rien n'a été écouté.

## 3. Mesurer et envoyer l'écoute réelle : `PUT /me/progress/:teachingId`

Route existante (reprise de lecture). **Nouveau champ facultatif** dans le corps :

| Champ | Type | Contenu |
|---|---|---|
| `listenedSec` | entier 0 à 172 800 | **Temps réellement écouté, cumulé** pour ce message, en **secondes de média** (à la vitesse ×2, 60 s réelles comptent 120 s). |
| `updatedAt` | ISO 8601 | Existant. **À envoyer pour une écoute hors ligne synchronisée plus tard** (date de l'écoute sur l'appareil). |

La réponse contient en plus `listenedSec` (cumul connu du serveur). `GET /me/history` l'ajoute à `progress`.

### Comment le client calcule `listenedSec`

- Somme des **avancées régulières** de la position pendant la lecture. Quand l'événement de temps arrive
  toutes les ~250 ms : `delta = position - positionPrécédente`. Compter `delta` seulement si
  `0 < delta ≤ 1,5 + vitesse`. Un **saut** (curseur déplacé, `seeking`), une **pause**, un retour en arrière :
  ne rien compter et repartir de zéro pour la position précédente.
- Ne jamais envoyer plus que la durée du message ; le serveur plafonne de toute façon.
- **Cumul d'une visite à l'autre** : garder le cumul localement par message. À chaque réponse du serveur, si
  `réponse.listenedSec > envoyé`, ajouter l'écart à la base locale (autre appareil, visite précédente), pour ne
  pas perdre de temps ni repartir de zéro sur un nouvel appareil.
- Envoyer avec **chaque** `PUT /me/progress` (au plus toutes les 15 s, et à la pause, au saut, à la fin), et
  forcer un envoi juste avant d'appeler la route d'éligibilité.
- **Hors ligne** : mettre en file les progressions avec leur `updatedAt` d'origine et le cumul `listenedSec`
  atteint ; les renvoyer à la reconnexion. Le serveur accepte alors le cumul jusqu'à la durée du média.

### Comment le serveur le fait croître (anti-triche)

- Le cumul **ne diminue jamais** et est **plafonné à la durée du média** (celle connue du serveur).
- **Synchronisation en direct** (`updatedAt` absent ou à moins de 2 min de maintenant) : la croissance est
  bornée par le temps réel écoulé depuis la dernière synchronisation (`×3 + 15 s`). Un envoi « tout écouté » en une
  fois est donc ramené au rythme crédible. La **toute première** synchronisation en direct crédite 120 s au plus.
- **Synchronisation différée** (`updatedAt` plus ancien que 2 min : écoute hors ligne) : le cumul est accepté jusqu'à la
  durée du média, **même si la position envoyée est plus ancienne** que celle déjà enregistrée (la position, elle,
  reste « la plus récente l'emporte »).
- **Ancien client** (sans `listenedSec`) : le serveur déduit l'écoute de l'**avance de la position** entre deux
  synchronisations en direct, seulement si elle est compatible avec le temps écoulé. Un saut à la fin ne compte pas.
  Les écoutes d'avant cette version (`listenedSec = 0`) ne comptent pas : il faut réécouter.
- Limite connue : le cumul est déclaré par le client ; le serveur borne son rythme et sa taille mais ne peut pas
  prouver l'écoute (un client malveillant peut synchroniser lentement de fausses valeurs). La relecture par l'église
  reste le filet de sécurité.

## 4. Envoyer une note vocale ou une vidéo

Deux étapes : **envoyer le fichier**, puis **joindre son `id`** au témoignage.

### `POST /testimonies/media`  (connexion requise, multipart)

Champs : `format` = `VOICE` | `VIDEO`, `file` = le fichier. Limite : 10 envois par heure et par adresse (429).

| Format | Durée max | Taille max | Types acceptés (paramètres de codec ignorés) |
|---|---|---|---|
| `VOICE` | **120 s** (+1 s de tolérance) | **10 Mo** | `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/x-m4a`, `audio/aac`, `audio/mpeg`, `audio/mp3`, `audio/wav`, `audio/x-wav` |
| `VIDEO` | **90 s** (+1 s) | **100 Mo** | `video/mp4`, `video/quicktime`, `video/webm`, `video/x-m4v` |

Le serveur **mesure lui-même** la durée (ffprobe ; pour les WebM de navigateur sans durée dans l'en-tête, par
décodage) : le `durationSec` annoncé par le client n'est jamais cru. Refus : 413 (trop lourd), 400 (type refusé,
fichier illisible, durée dépassée : messages en français ou en anglais selon la langue).

Réponse `201` :

```json
{ "id": "…", "format": "VOICE", "status": "PROCESSING", "durationSec": 74, "sizeBytes": 412345, "error": null }
```

- Le fichier passe par le **pipeline de médias** : stockage (`STORAGE_DRIVER`), puis compression ffmpeg en arrière-plan
  (voix : m4a mono AAC 64 kbps ; vidéo : MP4 H.264 jusqu'à 1280 lignes de haut, adapté au format vertical).
  Pas de HLS pour les témoignages. Le fichier n'appartient à aucune église : il n'apparaît pas dans la médiathèque.
- `status` : `PROCESSING` puis `READY` (ou `FAILED`). Suivi : `GET /testimonies/media/:id` →
  `{ id, format, status, durationSec, sizeBytes, error }` (seulement ses propres fichiers, sinon 404).
- On peut **joindre le fichier dès `PROCESSING`** ; l'église ne pourra publier qu'à `READY`, et rien n'est montré
  au public avant.
- Enregistrement sur le web : `MediaRecorder` (`audio/webm;codecs=opus` ou `video/webm`) ; sur iOS : `audio/mp4`
  / `video/mp4`. La **réécoute avant envoi** est faite par le client, avec le fichier local. Le client
  doit aussi arrêter lui-même l'enregistrement à 120 s / 90 s.
- Un fichier envoyé mais jamais joint à un témoignage reste en stockage (voir « Limites »).

## 5. Créer, modifier ou retirer un témoignage

### `POST /teachings/:id/impact`  (route existante, champs ajoutés)

Corps :

| Champ | Type | Règle |
|---|---|---|
| `reasons` | `ImpactReason[]` | 1 à 3 raisons (inchangé). |
| `testimony` | string \| null \| absent | Texte (20 à 500). Voix/vidéo : **légende facultative** (mêmes limites si fournie). `null` : retire le témoignage (et son fichier). **Absent : conserve** le témoignage existant. |
| `anonymous` | boolean | Écrit seulement. `true` avec `VOICE`/`VIDEO` : **400**. |
| `format` | `TEXT` \| `VOICE` \| `VIDEO` | Défaut : `TEXT` (ou le format actuel si on ne change que `anonymous`/`reasons`). |
| `mediaId` | uuid | Voix/vidéo : `id` renvoyé par `POST /testimonies/media`. Doit être un fichier **de ce fidèle**, du bon type, pas en échec, pas déjà joint. Sans `format` : 400. |
| `consentMedia` | boolean | **Obligatoire à `true`** quand on joint un nouveau fichier (400 sinon). |
| `attendedService` | boolean | « J'étais présent au culte » : débloque sans 80 % (création d'un témoignage). |

Réponse inchangée : `{ helped: true, helpedCount, testimony: { id, status } | null }`.

Règles :
- **Création** d'un témoignage (écrit, voix ou vidéo) : exige 80 % réellement écoutés **ou** `attendedService: true`,
  sinon **403** « Écoutez au moins 80 % de ce message… » (la réaction « m'a aidé » seule, sans témoignage, n'a pas de seuil).
- Le serveur enregistre `listenedPercent` (part écoutée à l'envoi), `attendedService`, `mediaConsentAt`, et `seriesId` si
  le message est un épisode (un témoignage sur un épisode est **toujours** rattaché à sa série).
- **Modification** (nouveau texte, nouveau fichier, changement de format) : repasse en `PENDING`, ancien fichier supprimé.
  Pas de nouveau contrôle des 80 %.
- Limites existantes inchangées : 10 réactions par minute, 5 témoignages par heure (429).
- 403 pour l'équipe de l'église (inchangé).

### `POST /series/:id/testimonies`  (série ou podcast)

Mêmes champs que ci-dessus, plus `episodeId` (facultatif). Sans `episodeId`, l'épisode le plus écouté est retenu (le
premier si rien n'a été écouté, utile avec `attendedService`). L'épisode doit appartenir à la série (404 sinon).
Même réponse. Le témoignage est créé sur l'épisode (`teachingId`) avec `seriesId`.

### `DELETE /teachings/:id/impact`
Retire la réaction, le témoignage et son fichier (inchangé, fichier supprimé en plus).

### `GET /teachings/:id/impact` (connexion facultative)
`mine.testimony` gagne : `format`, `media`, `attendedService`, `listenedPercent`, `mediaConsentAt`, `seriesId`.

## 6. Lecture : forme des témoignages

### Public : `GET /teachings/:id/testimonies`, `GET /series/:id/testimonies`, `GET /testimonies/featured` (publics)

Chaque item gagne (les anciens champs restent) :

```json
{
  "id": "…", "text": "", "reasons": ["CONSOLED"], "author": { "displayName": "Awa" },
  "anonymous": false, "createdAt": "…", "teaching": { "…": "…" },
  "format": "VOICE",
  "media": { "id": "…", "format": "VOICE", "status": "READY", "durationSec": 74, "url": "https://…signée…" },
  "series": { "id": "…", "title": "Tenir bon" }
}
```

- `format` : `TEXT` | `VOICE` | `VIDEO` ; `media` : `null` pour un écrit ; `media.url` : lien **temporaire signé** (m4a pour
  la voix, MP4 pour la vidéo), à afficher puis rafraîchir comme les autres liens (`MEDIA_URL_TTL_MINUTES`).
- `text` vaut `""` pour une voix/vidéo sans légende : ne pas afficher de citation vide.
- Seuls les témoignages `APPROVED`, non masqués et dont le fichier est `READY` sont listés.
- `series` : `null` ou la série à laquelle le témoignage est rattaché (`teaching` = l'épisode concerné).
- Les mentions « Présent au culte » et « Écouté à X % » ne sont **jamais** publiques.
- Voix : petit lecteur avec forme d'onde simple (pas de pics côté API : dessiner une forme stable, ex. d'après `media.id`) et durée ; vidéo : carte verticale
  9:16 qui se lit en plein écran.

### Église : `GET /organizations/:orgId/testimonies`, `PATCH /testimonies/:id/moderation`, Super Admin `GET /admin/testimonies`

Chaque item gagne : `format`, `media` (comme ci-dessus : `url` signée pour **écouter / regarder avant de valider**),
`attendedService` (« Présent au culte »), `listenedPercent` (« Écouté à X % », `null` pour les anciens témoignages),
`mediaConsentAt` (date du consentement), `series`. Publier un témoignage dont le fichier n'est pas `READY` : 400.

## 7. Relance « Ce message vous a parlé ? 🙏 »

Pas de route : une affaire de client.

1. Dès que le temps réellement écouté atteint 80 % de la durée (mesure du lecteur, §3), et si le fidèle est connecté :
   envoyer la progression, puis appeler `GET /teachings/:id/testimony-eligibility`.
2. Si `eligible` et `!hasTestimony` et jamais relancé pour ce couple (compte, message) : afficher la carte douce
   « Ce message vous a parlé ? 🙏 Témoigner » avec **Écrire**, **Note vocale**, **Vidéo**, et **mémoriser** (stockage local,
   clé `compte + message`) qu'on l'a affichée. Une seule relance, même après fermeture ou rechargement.
3. Une action **Témoigner** reste visible dans la ligne d'actions du lecteur et de la page du message. Elle ouvre le
   formulaire : si `eligible` est faux, afficher « Encore X % à écouter » et, discrètement, « J'étais présent(e) au
   culte » (`canClaimAttendance`) qui débloque le formulaire et ajoute `attendedService: true`.
4. Voix/vidéo : case de consentement obligatoire, pas d'interrupteur d'anonymat (le dire), réécoute avant envoi.
5. Sur la page d'une série : appeler `GET /series/:id/testimony-eligibility` et envoyer via `POST /series/:id/testimonies`.

## 8. Modèle de données (migration `20261218120000_testimonies_v2`)

- `playback_progress.listened_sec` (int, défaut 0), `listened_synced_at` (heure serveur de la dernière synchronisation).
- `testimonies` : `format` (enum `TestimonyFormat` : `TEXT`, `VOICE`, `VIDEO`), `media_id` (unique, → `media_files`),
  `media_consent_at`, `attended_service`, `listened_percent`, `series_id` (→ `series`). `text` vaut `''` sans légende.
- `media_files.for_testimony` (booléen) : fichier de témoignage, hors médiathèque de l'église et hors HLS. Pas de nouvelle
  valeur de `MediaKind` : une voix est `AUDIO`, une vidéo est `VIDEO`.

## 9. Limites connues

- L'écoute réelle est déclarée par le client (voir §3) : bornée et plafonnée par le serveur, pas prouvée.
- Les fichiers envoyés mais jamais joints à un témoignage (abandon avant l'étape 2) ne sont pas nettoyés automatiquement ;
  ceux d'un témoignage retiré ou remplacé le sont. Les fichiers d'un compte supprimé ne sont pas encore purgés.
- `listened_sec` démarre à 0 pour les écoutes d'avant cette version : réécoute nécessaire (ou « présent au culte »).
- La verticalité de la vidéo n'est pas imposée par le serveur (durée, taille et type le sont) : c'est au client de
  guider l'enregistrement.
- Pas de limite de témoignages par message pour une série : un fidèle a au plus un témoignage par épisode.

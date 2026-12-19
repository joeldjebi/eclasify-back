# Doublage humain (étape 2)

Une église peut fournir, pour un message, une **piste audio dans l'autre langue** (fr ↔ en) : la
voix de l'interprète du culte, ou un enregistrement fait après coup. Les fidèles peuvent alors
écouter ou regarder le message dans cette langue. Pas de doublage par IA dans cette étape (la
colonne `source` vaut `HUMAN` ; un futur `AI` est prévu).

Règles : une piste par (message, langue), langue ≠ langue originale (`Teaching.language`, fr ou en
seulement) ; les statistiques d'écoute, semences, téléchargements restent attachés au message.

## Flux côté église (console)

1. Envoyer l'enregistrement par l'upload existant, avec un champ de plus :
   `POST /api/v1/branches/:branchId/media` (multipart) `kind=AUDIO` **`purpose=DUBBING`** + `file`.
   Le fichier est traité (durée) mais reste hors médiathèque, sans HLS, sans sous-titres.
   Attendre `status: READY` (`GET /api/v1/media/:id`).
2. `PUT /api/v1/teachings/:id/dubs/:lang` `{ mediaId, offsetMs? }` : rattache (ou remplace) la piste.
   Refus 400 si la langue est celle du message, si la durée est hors tolérance, si le message n'a
   pas encore son HLS. 409 si un traitement est en cours pour cette langue.
3. La piste est traitée en tâche de fond (`PROCESSING` → `READY`, ou `FAILED` avec `error`) puis
   **publiée automatiquement**. `previewUrl` permet à l'église de la contrôler (même non publiée).
4. `PATCH …/dubs/:lang` `{ offsetMs }` : recaler la voix (retraitement). `POST …/publish`,
   `…/unpublish`, `DELETE …` : republier, retirer, supprimer (200 + même objet que le GET).

Droits : lecture (`GET`) = tout rôle de la branche ; écriture = responsable (org/branche) ou
prédicateur du message, comme les sous-titres.

## Calage de la voix

- **Durée** : l'enregistrement doit durer comme le média, à **±3 % ou ±5 s** près (le plus grand
  des deux). Au-delà : 400 avec les deux durées et l'écart accepté.
- **Décalage** `offsetMs` (−30 000 à +30 000) : positif = la voix démarre plus tard (silence
  ajouté au début) ; négatif = la voix démarre plus tôt (début coupé).
- L'API cale ensuite la piste sur la **durée exacte du média** (silence ajouté ou fin coupée) et
  **normalise le volume** (loudnorm −16 LUFS, mono 44,1 kHz). Remarque : l'audio original n'est
  pas normalisé aujourd'hui ; seule la piste doublée l'est.

### Conseils à l'église pour enregistrer

- Enregistrer la voix de l'interprète **pendant le culte, sur le même départ que la vidéo** (lancer
  les deux enregistrements ensemble) : le calage est alors presque nul.
- Après coup : réécouter la vidéo au casque et parler en suivant, sans couper ni accélérer ; garder
  le même point de départ (la première seconde du message) que la vidéo.
- Un fichier de la même durée que le message (± quelques secondes) : si la voix commence 2 s trop
  tard, mettre `offsetMs = -2000` ; trop tôt, `offsetMs = 2000`. Contrôler avec `previewUrl`.
- Éviter le bruit de salle (micro près de la bouche, casque) : la normalisation relève aussi le bruit.
- Formats : MP3, M4A, AAC, WAV, OGG, FLAC, WebM (300 Mo max).

## HLS : comment une langue est jouée sans réencoder l'image

Chaque variante vidéo de l'original (240p–720p) contient **l'image et le son mélangés**. Pour
jouer une autre langue, sans réencoder l'image :

1. **Piste doublée** : encodée dans les mêmes variantes audio (légère + standard, mêmes réglages,
   segments fMP4 de 6 s), sous `<hlsPrefix>dub/<lang>/v<n>/`.
2. **Images sans son** : au premier doublage d'un média, remux (`-c:v copy`, **aucun réencodage**)
   de chaque variante vidéo vers `<hlsPrefix>silent/`. Les images clés tombent toutes les 6 s :
   les segments restent alignés (vérifié : mêmes durées de segments que l'original).
3. **Un master par langue**, généré à la demande par l'API (jeton, comme l'original) :
   `/api/v1/hls/{jeton}/{lang}-video/master.m3u8` associe les variantes sans son à un groupe
   `EXT-X-MEDIA TYPE=AUDIO` qui ne contient **que** cette langue (`DEFAULT=YES, AUTOSELECT=YES,
   LANGUAGE`). Un lecteur qui ne sait pas choisir une piste (video_player Flutter, hls.js,
   AVPlayer, ExoPlayer) joue donc la bonne langue. `…/{lang}-audio/master.m3u8` : voix seule
   (légère + standard).
   Les playlists d'image sans son sont servies sous `…/{lang}-video/silent-{id}.m3u8` (fichiers
   stockés : `silent/{id}.m3u8`). `…/{lang}-video/{id}.m3u8` (ex. `240p`) renvoie un master à
   **une seule** variante (cette image sans son + le groupe audio de la langue) : les lecteurs
   qui remplacent `master.m3u8` par `{id}.m3u8` (mode économie de data de l'app) gardent la voix.
4. **L'original ne change pas** : mêmes URL `hlsUrl` / `audioHlsUrl`, mêmes fichiers. Les
   variantes existantes ne sont jamais supprimées.

Les pistes non publiées ne sont servies qu'avec un jeton d'aperçu (délivré à l'église
authentifiée, dans `previewUrl`) ; un jeton public reçoit 404. Les fichiers d'une version ne sont
jamais réutilisés (`v<n>`) : pas de segment périmé dans les caches après un recalage.

## API publique

`GET /api/v1/catalog/teachings/:id` reçoit `audioTracks` : l'original d'abord (mêmes URL que
`hlsUrl` / `audioHlsUrl`), puis les doublages publiés et prêts. Chaque élément porte aussi
`downloadUrl` / `downloadSize` (fichier hors ligne de cette langue).
`POST /api/v1/catalog/teachings/:id/downloads` accepte `language` (fr, en) : la réponse contient
alors en plus `{ language, downloadUrl, downloadSize }` (la version doublée si elle existe, sinon
l'original). Sans `language`, la réponse est inchangée.

## Stockage (Wasabi)

Par message vidéo : au **premier** doublage, les images sans son pèsent environ **85 % du HLS
vidéo existant** (c'est le flux image de chaque variante, sans les ~64 kbps d'audio) ; mesure sur
un test de 47 s : HLS 14,8 Mo, images sans son 12,6 Mo. Supprimées avec la dernière piste du
message. Par **langue** : voix légère + standard ≈ 100 kbps (≈ 45 Mo/h) + fichier hors ligne
(≈ 360p, copie sans réencodage). Messages audio : seulement la voix (≈ 45 Mo/h) + le m4a léger.

Suppression : piste, enregistrement fourni et fichiers sont supprimés par `DELETE …/dubs/:lang`
et par la suppression du média dans la médiathèque (tout est sous `<hlsPrefix>`, supprimé en une
fois ; les enregistrements de doublage sont des médias à part, supprimés aussi).

## Exploitation

- `DUBBING_ENABLED` (défaut `true`) ; la fonction se déclare indisponible (`enabled: false`, PUT en
  503) si ffmpeg est absent. Utilise `FFMPEG_THREADS`, priorité basse (nice/ionice) et le verrou
  `MEDIA_LOCK_PATH` : une conversion à la fois sur la machine, avec le HLS.
- File = table `dub_tracks` (statut `PROCESSING` = en file ou en cours) : une piste à la fois,
  reprise automatique après redémarrage, 3 essais espacés de 5 min × n pour les pannes passagères.
- Désactivé en `NODE_ENV=test` (comme les sous-titres) ; moteur remplaçable (`DUBBING_ENGINE`).

# Doublage (étape 2) : humain et automatique

Une église peut proposer un message dans **l'autre langue** (fr ↔ en), de deux façons :

- **Doublage humain** (`source = HUMAN`) : elle fournit une piste audio, la voix de l'interprète du
  culte ou un enregistrement fait après coup.
- **Doublage automatique** (`source = AI`) : une voix de synthèse gratuite, installée sur notre
  serveur (Kokoro), lit les sous-titres traduits du message. Voir « Doublage automatique » plus bas.

Les fidèles peuvent alors écouter ou regarder le message dans cette langue.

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

## Doublage automatique (voix de synthèse)

Décidé avec l'utilisateur : voix **générique** (homme ou femme, jamais clonée), choisie par l'église,
déclenchée **d'office pour chaque message** (décision du 2026-12-21, voir « Doublage d'office ») ou
message par message par l'église, mention « Doublage automatique » chez les fidèles. **Publiée dès
qu'elle est prête** (décision du 2026-12-21, `DUBBING_AI_AUTO_PUBLISH=true` par défaut) ; avec
`DUBBING_AI_AUTO_PUBLISH=false`, l'église doit l'écouter puis la publier (`{ listened: true }`). Gratuit : tout tourne sur le serveur, rien n'est envoyé à un service.

### Doublage d'office

Toutes les 30 s, `scanAuto()` met en file le doublage des messages **publiés** (fr ↔ en, audio ou
vidéo, HLS prêt) dont les sous-titres de l'autre langue sont prêts, avec la voix
`DUBBING_AI_AUTO_VOICE` (`male` par défaut), publié dès qu'il est prêt. `media_files.auto_dub_at`
marque le média : **une seule fois** par média, une piste supprimée par l'église n'est pas recréée
et une voix enregistrée par l'église n'est jamais remplacée. Un brouillon est doublé à sa
publication. `DUBBING_AI_AUTO=false` coupe le doublage d'office (l'église lance alors elle-même).

### Flux côté église

1. Les **sous-titres de la langue du doublage** doivent exister (traduction automatique, relue ou
   non) : la voix lit exactement ce texte. Une église qui corrige la traduction dans l'éditeur de
   sous-titres corrige donc aussi le doublage (après relance).
2. `POST /api/v1/teachings/:id/dubs/:lang/auto` `{ voice: "male" | "female" }` → piste `AI` en
   `PROCESSING`, publiée dès qu'elle est prête (`published: true`, le catalogue ne montre que les
   pistes `READY`). Relance possible (autre voix, sous-titres corrigés). 409 si une voix enregistrée par l'église existe
   déjà pour cette langue (jamais écrasée), 400 si les sous-titres ne sont pas prêts.
3. Prête : visible des fidèles ; l'église peut l'écouter (`previewUrl`) et la retirer
   (`…/unpublish`). Si `DUBBING_AI_AUTO_PUBLISH=false` : publiée seulement par
   `POST …/:lang/publish` `{ listened: true }` (400 sans `listened`). `PATCH` (calage) est refusé
   pour une voix de synthèse.
4. `GET …/dubs` : `auto = { enabled, autoPublish, voices, language, subtitlesReady }` ; chaque piste porte
   `voice`, `fastShare` (part de phrases accélérées, 0 à 1) et `outdated` (sous-titres modifiés
   depuis ce doublage : à relancer pour entendre la correction).

Public : `audioTracks[].automatic` vaut `true` pour une voix de synthèse (les apps affichent
« Doublage automatique »).

### Fabrication de la voix (`src/dubbing/ai-voice.ts`)

1. Les sous-titres sont réunis en **phrases entières** (même regroupement que la traduction) : une
   voix lit mal des morceaux de 84 caractères.
2. `scripts/dubbing/kokoro_tts.py` (Python isolé `-I`, `nice -n 19`, `KOKORO_THREADS` cœurs) lit
   chaque phrase : PCM 16 bits mono 24 kHz, par lots de 150 phrases.
3. Chaque phrase commence quand l'orateur la dit (début de son premier sous-titre). Trop longue pour
   sa place (jusqu'à la phrase suivante) : accélérée au plus de **×1,25** (`atempo`) ; le retard
   restant se rattrape aux silences suivants. Jamais deux phrases l'une sur l'autre.
4. Assemblage en flux sur toute la durée du message, puis **son d'origine en fond** à
   `DUBBING_AI_BACKGROUND_VOLUME` (0,12 par défaut : musique et ambiance de l'église restent
   audibles, très bas ; 0 = voix seule). Le reste est la chaîne du doublage humain (calage à la
   durée exacte, normalisation −16 LUFS, HLS, fichier hors ligne).

Voix (choisies à l'écoute le 2026-12-21, Kokoro v1.0) :

| Langue du doublage | Homme | Femme |
|---|---|---|
| Anglais | `bm_george` (britannique) | `af_bella` |
| Français | mélange 50 % `ff_siwis` + 50 % `am_michael` (Kokoro n'a pas de voix d'homme française) | `ff_siwis` |

Débit 0,95. Durée de calcul mesurée sur un Mac M1 Pro : environ 8 s pour 30 s de parole (4 cœurs).

### Installation sur le serveur (une fois)

Modèle Kokoro v1.0 (licence Apache 2.0), environ 330 Mo :

```bash
sudo mkdir -p /opt/kokoro/models && cd /opt/kokoro
sudo python3 -m venv venv
sudo ./venv/bin/pip install --upgrade pip
sudo ./venv/bin/pip install kokoro-onnx soundfile
sudo curl -fL -o models/kokoro-v1.0.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
sudo curl -fL -o models/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
sudo chmod -R a+rX /opt/kokoro
# Essai (doit afficher {"items": [{"file": ..., "seconds": ...}]})
mkdir -p /tmp/kokoro-essai && echo '{"lang":"en-gb","voices":[["bm_george",1]],"speed":0.95,"out":"/tmp/kokoro-essai","texts":["God has not forgotten your name."]}' | \
  KOKORO_MODELS_DIR=/opt/kokoro/models /opt/kokoro/venv/bin/python -I \
  /home/eclesify/app/api/scripts/dubbing/kokoro_tts.py
```

Puis dans le `.env` : `KOKORO_PYTHON=/opt/kokoro/venv/bin/python` et
`KOKORO_MODELS_DIR=/opt/kokoro/models`, et redémarrer l'API.

Si l'essai échoue avec `libespeak-ng.so: failed to map segment from shared object`, `/tmp` est
monté « noexec » (cas de notre serveur) : la prononciation y copie espeak-ng avant de le charger.
Donner un dossier temporaire exécutable, accessible à l'utilisateur de l'API :
`KOKORO_TMPDIR=/home/eclesify/app/kokoro-tmp` (créé par le script s'il manque), et ajouter
`KOKORO_TMPDIR=…` devant la commande d'essai. Sans ces deux réglages, le doublage
automatique se déclare indisponible (`auto.enabled = false`, `POST …/auto` en 503) ; le doublage
humain n'est pas touché.

# Lecture HLS : contrat pour les clients (app mobile, site web)

Les prédications (1 à 3 h) sont écoutées avec une data mobile chère et des réseaux faibles. En plus des
fichiers historiques (m4a AAC 64 kbps, MP4 480p), l'API prépare du **HLS adaptatif** (segments de 6 s) et un
**audio léger**, et sert la lecture avec un **bucket privé** (Wasabi). Tout est **rétrocompatible** : les champs
existants ne changent pas ; les nouveaux champs sont `null` tant que le HLS n'est pas prêt.

## Champs ajoutés

Là où un enseignement renvoie aujourd'hui `streamUrl` / `videoUrl` (détail catalogue
`GET /api/v1/catalog/teachings/:id`, détail Super Admin `GET /api/v1/admin/teachings/:id`, témoignages en
modération, champ `teaching`) :

| Champ | Type | Contenu |
|---|---|---|
| `hlsUrl` | string \| null | Master playlist HLS : **audio** pour un enseignement audio, **vidéo** (image + son) pour une vidéo. `null` si le HLS n'est pas prêt. |
| `audioHlsUrl` | string \| null | Vidéo seulement : master playlist **audio seul** (option « vidéo en audio seul »). `null` pour un audio, ou une vidéo muette. |
| `downloadUrl` | string \| null | Fichier **léger** pour le hors-ligne : m4a (audio léger) pour un audio, MP4 360p pour une vidéo. URL signée, valable `MEDIA_URL_TTL_MINUTES` (comme `streamUrl`). |
| `downloadSize` | number \| null | Taille exacte de `downloadUrl`, en octets (à afficher avant de télécharger). |
| `hlsQualities` | array \| null | Les variantes, avec leur poids (voir ci-dessous). |

`hlsQualities[]` : `{ id, type, height, bitrate, peakBitrate, sizeBytes, codec }`

- `id` : `light`, `standard` (audio seul) ; `240p`, `360p`, `480p`, `720p` (vidéo, avec son 64 kbps mono).
- `type` : `"audio"` ou `"video"` ; `height` : `null` pour l'audio.
- `bitrate` : débit moyen réel (bits/s) ; `peakBitrate` : pic d'un segment (= `BANDWIDTH` du master).
- `sizeBytes` : poids **réel** de la variante pour ce message. Estimation pour un autre message : `bitrate × durée / 8`.
- `codec` : `h264`, `aac-lc` ou `he-aac` (l'audio léger est HE-AAC 32 kbps si le serveur a `libfdk_aac`, sinon AAC-LC 48 kbps).

Le catalogue en liste (`/catalog/teachings`…) n'a, comme avant, aucun lien de lecture : il faut le détail.
Le back-office reçoit en plus `hlsStatus` (`PENDING`, `PROCESSING`, `READY`, `FAILED`, ou `null` pour un ancien
message pas encore converti) sur `GET /api/v1/media/:id`, sur la médiathèque et sur le détail Super Admin
(`hlsStatus`, `hlsError`).

### Recommandation côté client

1. `hlsUrl` non nul : lire le HLS (hls.js, AVPlayer, ExoPlayer/Media3).
2. Sinon : repli sur `streamUrl` (audio) ou `videoUrl` (vidéo), comme aujourd'hui.
3. « Économiser la data » : l'audio est listé du plus léger au plus lourd (`light` en premier, niveau 0) ;
   plafonner le débit (iOS `preferredPeakBitRate`, ExoPlayer `setMaxVideoBitrate`, hls.js `autoLevelCapping` /
   `startLevel: 0`) ou lire `audioHlsUrl` pour une vidéo.
4. Hors-ligne : `downloadUrl` (avec `downloadSize`) ; continuer à signaler le téléchargement par
   `POST /api/v1/catalog/teachings/:id/downloads` (inchangé).
5. Un `403` sur une playlist = jeton expiré : relire le détail de l'enseignement pour obtenir un nouveau `hlsUrl`.

## Lecture avec un bucket privé

```
hlsUrl      = {PUBLIC_API_URL}/api/v1/hls/{jeton}/{audio|video}/master.m3u8
variantes   = …/hls/{jeton}/{audio|video}/{id}.m3u8      (URI relatives dans le master : le jeton suit)
segments    = URL signées Wasabi, écrites par l'API dans la playlist de variante
```

- **Jeton** : HMAC (clé dérivée de `JWT_ACCESS_SECRET`), lié à l'identifiant du média, expire après
  `HLS_PLAYLIST_TOKEN_TTL_MINUTES` (6 h par défaut). Il est délivré avec le détail de l'enseignement, donc selon
  **la même règle d'accès que la lecture actuelle** (catalogue public : enseignement visible/publié). Sans jeton
  valide : `403`. Média sans HLS prêt ou variante inconnue : `404`. Aucun en-tête `Authorization` n'est nécessaire,
  donc AVPlayer, ExoPlayer et hls.js chargent tout avec leur réseau natif.
- **Segments** : l'API réécrit chaque URI (`#EXT-X-MAP` et segments) en URL signée du stockage.
  - Validité `HLS_SEGMENT_URL_TTL_HOURS` (12 h par défaut, minimum 4 h) : couvre une écoute de 3 h, même mise en pause.
  - Les URL sont **stables à l'heure près** (date de signature arrondie à l'heure) : mêmes URL pendant une heure,
    donc cache du navigateur / du lecteur. Le jeton est arrondi de la même façon.
  - Les segments sont envoyés avec `Cache-Control: public, max-age=31536000, immutable`.
- **En-têtes des playlists** : `Content-Type: application/vnd.apple.mpegurl`, `Cache-Control: private, max-age=600`,
  `Vary: Accept-Encoding`, gzip si le client l'accepte (une playlist de variante d'un message de 3 h pèse ~700 Ko
  en clair, ~100 Ko en gzip).
- **CORS** : l'API répond avec `CORS_ORIGINS` (déjà utilisé par le site) ; les segments viennent de Wasabi, dont le
  bucket doit autoriser les origines du site (section suivante). L'app mobile n'est pas concernée.
- En stockage local (`STORAGE_DRIVER=local`, développement), les segments sont des liens signés
  `/api/v1/files/{jeton}/{nom}.m4s` servis par l'API ; avec ffmpeg, ajouter `-allowed_extensions ALL` pour lire
  le master de développement.

### Configuration CORS du bucket Wasabi (à appliquer par vous, non exécutée ici)

hls.js lit les segments depuis le navigateur : il faut autoriser `GET`/`HEAD` et l'en-tête `Range`.
`put-bucket-cors` **remplace** toute la configuration du bucket (il est partagé : `baobaa`, préfixe `eclesify`).
Lisez donc d'abord l'existant et fusionnez :

```bash
aws s3api get-bucket-cors --bucket baobaa \
  --endpoint-url https://s3.us-central-1.wasabisys.com --profile wasabi    # sauvegarde / fusion
aws s3api put-bucket-cors --bucket baobaa --cors-configuration file://wasabi-cors.json \
  --endpoint-url https://s3.us-central-1.wasabisys.com --profile wasabi
```

`wasabi-cors.json` (ajoutez/retirez les origines locales selon vos besoins) :

```json
{
  "CORSRules": [
    {
      "ID": "eclesify-hls-lecture",
      "AllowedOrigins": [
        "https://eclesify.com",
        "https://pro.eclesify.com",
        "https://sa.eclesify.com",
        "https://front.3virgules.online",
        "https://pro.3virgules.online",
        "https://sa.3virgules.online",
        "http://localhost:3100",
        "http://localhost:5173"
      ],
      "AllowedMethods": ["GET", "HEAD"],
      "AllowedHeaders": ["Range", "Origin", "Accept", "Content-Type", "If-None-Match", "If-Modified-Since"],
      "ExposeHeaders": ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Content-Type"],
      "MaxAgeSeconds": 3600
    }
  ]
}
```

## Encodage (src/media/hls)

Un seul passage ffmpeg décode la source une fois et produit toutes les variantes (`filter_complex` avec `split`
et `asplit`). Segments **fMP4** de 6 s (`-hls_segment_type fmp4`, `#EXT-X-INDEPENDENT-SEGMENTS`) : sans l'enveloppe MPEG-TS,
plus légers pour de l'audio ; lus par hls.js, AVPlayer (iOS 10+) et ExoPlayer.
Le master est écrit par l'API (et non par ffmpeg) pour que `BANDWIDTH` (pic réel d'un segment),
`AVERAGE-BANDWIDTH`, `RESOLUTION`, `FRAME-RATE` et `CODECS` soient mesurés, pas devinés.

**Audio** (mono, 44,1 kHz) : `light` HE-AAC 32 kbps (`-c:a libfdk_aac -profile:a aac_he`) ou, sans `libfdk_aac`,
AAC-LC 48 kbps ; `standard` AAC-LC 64 kbps.
**Vidéo** (H.264 main 3.1, `yuv420p`, `veryfast`, cadence de la source plafonnée à 30 i/s,
`-g` = `-keyint_min` = 6 s × i/s, `-sc_threshold 0` : images clés alignées sur les segments) :

| Variante | CRF | maxrate | bufsize | Son intégré |
|---|---|---|---|---|
| 240p | 30 | 220 kbps | 440 kbps | AAC 64 kbps mono |
| 360p | 29 | 450 kbps | 900 kbps | idem |
| 480p | 28 | 800 kbps | 1 600 kbps | idem |
| 720p (source ≥ 720p seulement) | 27 | 1 500 kbps | 3 000 kbps | idem |

Une variante plus haute que la source n'est jamais créée (pas d'agrandissement). Le son est **intégré à chaque
variante vidéo** plutôt qu'en piste séparée : c'est le plus compatible (AVPlayer, ExoPlayer, hls.js, Safari natif)
et évite les cas limites des groupes `EXT-X-MEDIA` ; le coût (64 kbps stockés par variante) est négligeable. L'audio
seul est servi à part par `audioHlsUrl`.

**Hors-ligne** : copie sans réencodage (`-c copy -movflags +faststart`) de `light` (`download.m4a`) ou de la
variante 360p (`download.mp4`).

Stockage : `…/media/{id}/hls/{audio|video}/{master.m3u8, {id}.m3u8, {id}/init_N.mp4, {id}/seg_00000.m4s…}` et
`…/media/{id}/download.{m4a|mp4}`.

### Conversion : file, priorité, reprise

- ffmpeg et ffprobe sont lancés avec `nice -n 19` (et `ionice -c3` sous Linux), `FFMPEG_THREADS` threads (2).
- **Une seule conversion à la fois** : file en mémoire (envois avant rattrapage) + verrou de fichier
  (`MEDIA_LOCK_PATH`, par défaut `$TMPDIR/eclesify-media-conversion.lock`) qui s'applique aussi au script de
  rattrapage ; un verrou laissé par un processus mort est repris.
- Un nouvel envoi : MP4 / m4a d'abord (le message est publiable et lisible tout de suite), puis HLS avec la même
  source. Un échec du HLS (`hlsStatus = FAILED`) n'affecte pas le message.
- Au démarrage, un HLS interrompu (`PENDING` / `PROCESSING`) est repris en priorité basse.

## Rattrapage des anciens messages

```bash
cd /chemin/de/l-api
npm run media:hls                     # tous les médias READY sans HLS, du plus récent au plus ancien, un par un
npm run media:hls -- --limit 5        # essai sur 5 médias
npm run media:hls -- --id <uuid>      # un média précis
npm run media:hls -- --retry-failed   # retente aussi les échecs
nohup npm run media:hls > hls-backfill.log 2>&1 &    # en tâche de fond
```

Reprenable (l'état est en base) : après un arrêt (Ctrl+C = fin de la conversion en cours puis arrêt propre),
relancer la même commande. Les fichiers MP4 / m4a existants ne sont pas modifiés. Pendant la conversion le média
affiche « Optimisation en cours » dans le back-office. Option : `HLS_BACKFILL_ON_BOOT=true` lance le même
rattrapage en tâche de fond au démarrage de l'API (désactivé par défaut).

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `HLS_BACKFILL_ON_BOOT` | `false` | Rattrapage en tâche de fond au démarrage |
| `HLS_SEGMENT_URL_TTL_HOURS` | `12` | Validité des URL de segments (4 à 168 h) |
| `HLS_PLAYLIST_TOKEN_TTL_MINUTES` | `360` | Validité du jeton de playlist |
| `HLS_LIGHT_AUDIO_CODEC` | `auto` | `auto` (HE-AAC si `libfdk_aac`, sinon AAC-LC 48k), `aac-lc`, `he-aac` (exige `libfdk_aac`) |
| `FFMPEG_THREADS` | `2` | Threads ffmpeg |
| `MEDIA_LOCK_PATH` | `$TMPDIR/eclesify-media-conversion.lock` | Verrou « une conversion à la fois » |

`PUBLIC_API_URL` doit être l'adresse publique de l'API (elle sert à construire `hlsUrl`).

## ffmpeg sur le serveur

Ubuntu 22.04 : `apt install ffmpeg` fournit **ffmpeg 4.4.2** (vérifié dans un conteneur `ubuntu:22.04`) :
tous les arguments ci-dessus y fonctionnent (HLS fMP4, `-var_stream_map` avec `name:`, sorties audio seul et
muxées dans un même passage). Cette version n'a **pas** `libfdk_aac` (non libre, absent des paquets Ubuntu) et
l'encodeur AAC natif ne produit que de l'AAC-LC (`-profile:a aac_he` est refusé) : l'audio léger est donc de
l'**AAC-LC mono 48 kbps** (−25 % par rapport aux 64 kbps actuels). Pour du vrai HE-AAC 32 kbps (−50 %), installer
un ffmpeg compilé avec `--enable-libfdk-aac` (ex. build statique ou compilation locale) dans le `PATH` de l'API :
la détection est automatique (`ffmpeg -encoders`), le master annonce alors `mp4a.40.5`.

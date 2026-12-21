# Sous-titres automatiques (français / anglais)

Transcription de la parole **sur notre serveur** (whisper.cpp), traduction vers l'autre langue **gratuite, sur notre
serveur** (modèles Argos Translate / OPUS-MT lancés avec CTranslate2, voir plus bas) ou, si une clé est fournie, par l'API
Claude (`@anthropic-ai/sdk`). Pistes de sous-titres par (message, langue), relecture et publication par l'église.
Le doublage viendra plus tard : les sous-titres sont des pistes par langue (`SubtitleTrack`), un doublage aura ses
propres pistes audio par langue, sans toucher à celles-ci.

## Fonctionnement

1. **Déclenchement automatique** : un message (enseignement audio ou vidéo, jamais un témoignage ni une note vocale)
   dont le fichier est prêt et sans tâche est mis en file. Une passe tourne toutes les 30 s ; elle ne regarde que les
   messages créés depuis `SUBTITLES_AUTO_MAX_AGE_DAYS` jours (3 par défaut ; `0` = rattrape aussi tout l'existant,
   les plus récents d'abord). À la demande : `POST /api/v1/teachings/:id/subtitles/generate`.
2. **File persistée** (`subtitle_jobs`, une ligne par média) : une seule transcription à la fois, en priorité basse
   (`nice -n 19` et `ionice -c3`, comme ffmpeg). Statuts `QUEUED`, `TRANSCRIBING`, `TRANSLATING`, `READY`, `FAILED`.
   Au démarrage, les tâches interrompues repartent de la file. 3 essais au plus (nouvel essai différé de 5 min, puis
   10 min) pour les erreurs passagères ; une erreur définitive (ex. aucune parole reconnue) échoue tout de suite.
   Le message d'erreur est lisible et traduit selon la langue de la requête.
3. **Transcription** : ffmpeg extrait un WAV 16 kHz mono temporaire, `whisper-cli -l <langue du message> -oj`, le JSON
   est converti en lignes `{start, end, text}` (secondes ; segments vides ou `[BLANK_AUDIO]` écartés, pas de
   chevauchement). Les phrases que whisper invente sur la musique ou le silence (« Sous-titrage Société Radio-Canada »,
   « Merci d'avoir regardé », « Amara.org »…, liste `HALLUCINATIONS`) sont écartées, et chaque segment est coupé en
   sous-titres lisibles de 84 caractères au plus, de préférence après une ponctuation, temps répartis selon la longueur
   (même règle pour les traductions). Avec `WHISPER_VAD_MODEL`, whisper ne transcrit que les passages parlés (`--vad`). Fichiers temporaires supprimés dans tous les cas.
4. **Traduction locale (par défaut, gratuite)** : `SUBTITLES_TRANSLATOR=auto` sans clé Claude, ou `local`. Les
   sous-titres sont regroupés en phrases entières (ponctuation forte, 6 morceaux ou 450 caractères au plus), traduits par
   `scripts/subtitles/argos_translate.py` (Python isolé `-I`, `nice -n 19`, 4 threads, JSON sur l'entrée et la sortie
   standard), puis chaque traduction est répartie sur les temps des morceaux d'origine selon leur longueur (morceaux
   réunis s'il y a moins de mots ; jamais de sous-titre vide). Paire de langues absente : échec définitif lisible.
   Qualité : correcte et naturelle sur les prédications testées (références bibliques, Saint-Esprit, citations), moins
   fine que Claude ; la relecture par l'église permet de corriger. Ordre de grandeur : une demi-seconde pour 7 phrases.
   **Traduction par Claude** (si `ANTHROPIC_API_KEY` en mode `auto`, ou `claude`) : modèle `claude-opus-5-5`, `output_config.effort: "low"`, sortie
   structurée (`output_config.format` json_schema : `{ translations: [{ i, text }] }`), lots de 100 lignes avec 4 lignes
   de contexte de chaque côté, vérification stricte (même nombre, mêmes indices, pas de ligne vide) puis un nouvel essai,
   puis échec. Requête `client.beta.messages.create` avec `betas: ["server-side-fallback-2026-07-01"]` et
   `fallbacks: "default"` ; `stop_reason: "refusal"` est géré (un nouvel essai, puis échec lisible). Prompt système fixe
   avec `cache_control` (mis en cache d'un lot à l'autre). Erreurs typées du SDK (`RateLimitError`,
   `APIConnectionError`, `InternalServerError`, `APIError`).
   `SUBTITLES_TRANSLATOR=none` : seule la langue parlée est sous-titrée.
5. **Pistes** : une par (média, langue), en base, lignes en JSON `{start,end,text}` (colonne `cues`). Choix : un
   message de 3 h fait environ 3 000 lignes (~300 Ko) ; le VTT est généré à la demande (millisecondes), et l'édition par
   l'église remplace simplement le JSON. Pas de fichier dans le stockage : rien à nettoyer, la suppression du média ou de
   l'enseignement supprime pistes et tâche (cascade). `source` : `TRANSCRIPTION`, `TRANSLATION`, `EDITED` (relue).
6. **Publication** : réglage de l'organisation `subtitlesAutoPublish` (vrai par défaut). Faux : les pistes générées
   restent en brouillon jusqu'à `publish`. Une regénération remet les pistes écrasées au réglage de l'organisation.
7. **Regénération** : les pistes `EDITED` sont conservées (la piste relue sert de source à la traduction) sauf
   `{ "force": true }`. `409` si une tâche est en cours.

Si `SUBTITLES_ENABLED` est faux, ou si le binaire ou le modèle est absent, la fonction est simplement indisponible :
aucune erreur au démarrage, `enabled: false` dans l'état, aucun impact sur le traitement des médias.

## Variables d'environnement

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `SUBTITLES_ENABLED` | `false` | Active la fonction |
| `WHISPER_BIN` | | Chemin de `whisper-cli` |
| `WHISPER_MODEL` | | Fichier du modèle ggml |
| `WHISPER_THREADS` | moitié des cœurs | Threads de whisper (recommandé en production : `12`) |
| `WHISPER_VAD_MODEL` | | Facultatif : modèle de détection de parole (`/opt/whisper.cpp/models/ggml-silero-v5.1.2.bin`), recommandé |
| `SUBTITLES_TRANSLATOR` | `auto` | `auto` (Claude si clé, sinon local), `local`, `claude` ou `none` |
| `ARGOS_PYTHON` | | Python de l'environnement de traduction locale (`/opt/argos/venv/bin/python`) |
| `ARGOS_PACKAGES_DIR` | | Dossier des modèles fr→en et en→fr (`/opt/argos/packages`) |
| `ANTHROPIC_API_KEY` | | Facultatif (payant) : clé de l'API Claude pour traduire à la place du traducteur local |
| `SUBTITLES_TRANSLATION_MODEL` | `claude-opus-5-5` | Modèle de traduction |
| `SUBTITLES_AUTO_MAX_AGE_DAYS` | `3` | Ancienneté maximale des messages traités automatiquement (`0` = tous) |

## Routes

Public (aucune connexion ; mêmes règles que la lecture du message) :

- Détail d'un enseignement `GET /api/v1/catalog/teachings/:id` : champ
  `subtitles: [{ language: "fr"|"en", label: "Français"|"English", auto: boolean, translated: boolean, url: "/api/v1/teachings/:id/subtitles/:lang.vtt" }]`
  (publiées seulement, `[]` sinon). `auto` : non relue par l'église.
- `GET /api/v1/teachings/:id/subtitles/:lang.vtt` : `text/vtt; charset=utf-8`, `Cache-Control: public, max-age=300`,
  `ETag` et `Last-Modified` (304 géré), `404` si la piste n'est pas publiée.

Église (connexion ; lecture : tout rôle de la branche ; écriture : responsable de la branche ou prédicateur du message) :

- `GET /api/v1/teachings/:id/subtitles` : `{ enabled, status: "NONE"|"QUEUED"|"TRANSCRIBING"|"TRANSLATING"|"READY"|"FAILED", error, tracks: [{ language, source, translated, published, cuesCount, updatedAt }] }`
- `GET /api/v1/teachings/:id/subtitles/:lang` : `{ language, source, published, cues: [{ start, end, text }] }`
- `PUT /api/v1/teachings/:id/subtitles/:lang` `{ cues }` : piste mise à jour (source `EDITED`). Temps croissants, `end > start`,
  dans la durée du média (2 s de tolérance), texte de 1 à 200 caractères, 5000 lignes au plus. Réponse : `{ language, source, published, cues }`.
- `POST /api/v1/teachings/:id/subtitles/:lang/publish` et `/unpublish` : renvoient l'état (comme le premier GET).
- `POST /api/v1/teachings/:id/subtitles/generate` `{ force?: boolean }` : relance ; renvoie l'état ; `409` si en cours ;
  `503` si la fonction est indisponible.
- Réglage : `PATCH /api/v1/organizations/:orgId` `{ subtitlesAutoPublish: boolean }` (administrateur du ministère) ;
  la valeur est dans `GET /api/v1/organizations/:orgId`.

Le corps du `PUT` peut dépasser 100 Ko : la limite est portée à 3 Mo pour cette seule route (`src/app.setup.ts`).

## Installation de whisper.cpp sur le serveur (Ubuntu 22.04, sans GPU, 24 cœurs, 94 Gio)

Modèle recommandé : **`large-v3-turbo` quantifié `q5_0`** (~550 Mo sur disque, ~1,5 Gio en mémoire). Sur CPU, c'est le
meilleur compromis ; la qualité fr/en reste très proche de la version pleine. Si, sur quelques vrais messages, la relecture
montre trop d'erreurs, passer à `large-v3-turbo` (non quantifié, ~1,6 Go) : même commande, autre nom de modèle.
`WHISPER_THREADS=12` : la moitié des cœurs, le serveur héberge aussi l'API, le site, PostgreSQL et d'autres projets.

```bash
sudo apt update
sudo apt install -y build-essential cmake git ffmpeg

# Compilation (CPU seul)
sudo git clone https://github.com/ggml-org/whisper.cpp /opt/whisper.cpp
sudo chown -R "$USER": /opt/whisper.cpp
cd /opt/whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j 8 --config Release     # binaire : build/bin/whisper-cli

# Modèle : script fourni par le dépôt
sh ./models/download-ggml-model.sh large-v3-turbo-q5_0   # fichier : models/ggml-large-v3-turbo-q5_0.bin
sh ./models/download-vad-model.sh silero-v5.1.2          # détection de parole : models/ggml-silero-v5.1.2.bin
```

Test manuel sur un extrait d'une minute, avec mesure du temps (remplacer `predication.mp3`) :

```bash
ffmpeg -y -v error -ss 600 -t 60 -i predication.mp3 -vn -ac 1 -ar 16000 -c:a pcm_s16le /tmp/extrait.wav
time ./build/bin/whisper-cli -m models/ggml-large-v3-turbo-q5_0.bin -f /tmp/extrait.wav \
  -l fr -t 12 -oj -of /tmp/extrait -np
head -c 600 /tmp/extrait.json
```

Le temps affiché divisé par 60 donne le facteur temps réel : sur 12 threads, comptez de l'ordre de 0,2 à 0,5 fois la
durée de l'audio (à mesurer sur le serveur, ce n'est pas garanti) ; un message d'une heure prendrait alors 12 à 30
minutes de calcul, en priorité basse.

Puis, dans le fichier d'environnement de l'API :

```
SUBTITLES_ENABLED=true
WHISPER_BIN=/opt/whisper.cpp/build/bin/whisper-cli
WHISPER_MODEL=/opt/whisper.cpp/models/ggml-large-v3-turbo-q5_0.bin
WHISPER_THREADS=12
ANTHROPIC_API_KEY=...
```

Redémarrer l'API. `GET /api/v1/teachings/:id/subtitles` renvoie `enabled: true` quand le binaire et le modèle sont trouvés.

## Installation du traducteur local gratuit (Argos / CTranslate2, sans PyTorch)

Deux modèles d'environ 65 Mo (fr→en et en→fr), deux bibliothèques Python légères. Rien n'est envoyé hors du serveur.

```bash
sudo apt install -y python3-venv unzip
sudo mkdir -p /opt/argos/packages && cd /opt/argos
sudo python3 -m venv venv
sudo ./venv/bin/pip install --upgrade pip
sudo ./venv/bin/pip install ctranslate2 sentencepiece
for p in fr_en en_fr; do
  sudo curl -fL -o /tmp/$p.argosmodel https://argos-net.com/v1/translate-$p-1_9.argosmodel
  sudo unzip -q -o /tmp/$p.argosmodel -d /opt/argos/packages && sudo rm /tmp/$p.argosmodel
done
sudo chmod -R a+rX /opt/argos
# Essai (doit afficher une phrase anglaise)
echo '{"from":"fr","to":"en","texts":["Car Dieu a tant aimé le monde."]}' | \
  ARGOS_PACKAGES_DIR=/opt/argos/packages /opt/argos/venv/bin/python -I \
  /home/eclesify/app/api/scripts/subtitles/argos_translate.py
```

Puis dans le `.env` : `ARGOS_PYTHON=/opt/argos/venv/bin/python` et `ARGOS_PACKAGES_DIR=/opt/argos/packages`.

## Coût de la traduction

Traducteur local : gratuit (calcul sur le serveur). Le reste de cette section ne concerne que Claude.

Une heure de parole représente environ 9 000 mots, soit 12 000 à 15 000 jetons de texte (français) ; le JSON des
lots, le contexte voisin et le prompt système (mis en cache) portent l'entrée à environ 30 000 à 40 000 jetons, la
sortie (traduction en JSON) à 20 000 à 25 000 jetons. Coût = ces volumes multipliés par le tarif de
`claude-opus-5-5` sur la page des prix d'Anthropic (tarif non reproduit ici, à vérifier au moment du déploiement ;
`effort: "low"` limite la réflexion). La transcription ne coûte rien (serveur).

## Tests

Les tests n'appellent jamais whisper ni l'API réelle : `TRANSCRIPTION_ENGINE` et `SUBTITLE_TRANSLATOR` sont remplacés par
de faux moteurs (`test/subtitles.e2e-spec.ts`) ; le client du SDK est simulé dans `subtitle-translator.spec.ts`.
`test/setup-env.ts` force `SUBTITLES_ENABLED=false` et retire `ANTHROPIC_API_KEY`.

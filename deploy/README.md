# Déploiement d'Eclesify (serveur cPanel/WHM)

Serveur partagé avec d'autres projets : Eclesify vit dans **son propre compte cPanel `eclesify`**, sans toucher aux autres comptes ni à la configuration globale.

| Élément | Choix |
|---|---|
| Compte cPanel | `eclesify` (domaine principal historique `front.3virgules.online` ; depuis la bascule, `eclesify.com` et ses sous-domaines `pro`, `sa`, `api` ; voir `MIGRATION-ECLESIFY-COM.md`) |
| Application | `/home/eclesify/app/` : `api/` (eclasify-back), `front/` (eclasify-front), `node/` (Node 22 local), `backups/` |
| Base | PostgreSQL 14 du serveur, base et utilisateur `eclesify` dédiés |
| API | service systemd `eclesify-api`, écoute **uniquement** sur `127.0.0.1:3600` |
| Relais Apache | fichier « include » cPanel `apache/api-proxy.conf` sur `api.eclesify.com` |
| HTTPS | AutoSSL de cPanel (Let's Encrypt), renouvelé automatiquement |

| Domaine | Contenu | Dossier web |
|---|---|---|
| `eclesify.com` | Site public (Next.js, relais vers le port 3601) ; `/s/<code>` relayé vers l'API | `public_html/eclesify.com` (`/.well-known` seulement) |
| `pro.eclesify.com` | Back-office des églises | dossier du domaine dans le compte |
| `sa.eclesify.com` | Console Super Admin (même application, espace déduit du domaine) | dossier du domaine dans le compte |
| `api.eclesify.com` | API (relais vers le port local) | — |

## Étapes (toutes en ligne de commande, en root)

1. Inspection du serveur.
2. Compte cPanel et domaines (`whmapi1 createacct`, `cpapi2 AddonDomain`), AutoSSL.
3. Base PostgreSQL dédiée, Node 22 local, clonage du code.
4. Configuration de l'API (`/home/eclesify/app/api/.env`) depuis `env/api.env.production.example`.
5. Premier déploiement : `scripts/deploy.sh`, migrations, données de départ (Côte d'Ivoire + Super Admin).
6. Service `systemd/eclesify-api.service` et relais Apache `apache/api-proxy.conf` (puis `/scripts/rebuildhttpdconf` et redémarrage d'Apache).
7. Landing page dans `public_html`, sauvegardes nocturnes (`scripts/backup.sh`), vérifications.

## Mises à jour

```bash
bash /home/eclesify/app/api/deploy/scripts/deploy.sh && systemctl restart eclesify-api
```

## ffmpeg et HLS

L'API convertit les audios et vidéos avec `ffmpeg` / `ffprobe` (`apt install ffmpeg`). Ubuntu 22.04 fournit
**ffmpeg 4.4.2**, suffisant pour tout le HLS (voir `docs/playback-hls.md`). Cette version n'a pas `libfdk_aac` : l'audio
léger est alors de l'AAC-LC 48 kbps au lieu de HE-AAC 32 kbps (détection automatique si vous installez un ffmpeg qui l'a).
Les conversions tournent en priorité basse (`nice`), une à la fois. Le bucket Wasabi doit autoriser le CORS du site
(JSON dans `docs/playback-hls.md`, à appliquer vous-même : `put-bucket-cors` remplace la configuration existante).

## Lives et temps réel (WebSocket)

Les lives sont diffusés en temps réel par Socket.IO (`wss://api.eclesify.com/socket.io/`, namespace `/realtime`).
Apache doit faire passer les WebSockets (une seule fois, en root) :

```bash
# 1. Module WebSocket du relais (EasyApache 4)
apt-get install -y ea-apache24-mod-proxy-wstunnel   # Ubuntu (dnf install -y ea-apache24-mod_proxy_wstunnel sur AlmaLinux)
apachectl -M | grep -E 'proxy_wstunnel|rewrite'      # doit afficher les deux modules
# 2. Recopier le relais mis à jour (std et ssl)
cp /home/eclesify/app/api/deploy/apache/api-proxy.conf /etc/apache2/conf.d/userdata/std/2_4/eclesify/api.eclesify.com/eclesify-proxy.conf
cp /home/eclesify/app/api/deploy/apache/api-proxy.conf /etc/apache2/conf.d/userdata/ssl/2_4/eclesify/api.eclesify.com/eclesify-proxy.conf
/scripts/rebuildhttpdconf && apachectl -t && /scripts/restartsrv_httpd
# 3. Vérifier (doit répondre « 0{"sid":… »)
curl -s "https://api.eclesify.com/socket.io/?EIO=4&transport=polling" | head -c 80
```

Ajoutez `https://eclesify.com` à `CORS_ORIGINS` (le site s'y connecte directement), et,
facultativement, `YOUTUBE_API_KEY` pour détecter automatiquement le début et la fin des lives YouTube.

## Commandes utiles

| Besoin | Commande |
|---|---|
| État de l'API | `systemctl status eclesify-api` |
| Journaux de l'API | `journalctl -u eclesify-api -f` |
| Redémarrer l'API | `systemctl restart eclesify-api` |
| Certificats | `/usr/local/cpanel/bin/autossl_check --user=eclesify` |
| Sauvegardes | `ls /home/eclesify/app/backups` |
| Anciens messages en HLS (streaming adaptatif ; reprenable, un par un, priorité basse) | `cd /home/eclesify/app/api && sudo -u eclesify env PATH=/home/eclesify/app/node/bin:$PATH nohup npm run media:hls > /home/eclesify/hls-backfill.log 2>&1 &` (`-- --dry-run` pour compter) |
| Pochettes manquantes (après la mise à jour qui les introduit) | `cd /home/eclesify/app/api && sudo -u eclesify env PATH=/home/eclesify/app/node/bin:$PATH npm run media:thumbnails` |

## Envoi des SMS (codes de connexion)

L'API choisit son fournisseur avec `SMS_DRIVER` ; les SMS partent en arrière-plan (la réponse de
`/auth/otp/request` ne dépend pas du fournisseur), avec 2 nouvelles tentatives (1 s puis 4 s) et un
délai maximal de `SMS_TIMEOUT_MS` par appel. Un échec définitif est écrit dans les journaux
(`journalctl -u eclesify-api`) et dans le journal d'activité (`audit_logs`, action `sms.failed`),
sans le code ni le numéro complet.

| `SMS_DRIVER` | Variables à renseigner | Remarques |
|---|---|---|
| `log` | — | Développement/staging : le SMS est seulement écrit dans les journaux. **Refusé en production.** |
| `orange` | `ORANGE_SMS_CLIENT_ID`, `ORANGE_SMS_CLIENT_SECRET`, `ORANGE_SMS_SENDER` (`tel:+2250000`), `ORANGE_SMS_SENDER_NAME` (facultatif) | Orange SMS API Côte d'Ivoire (developer.orange.com → MyApps). Le nom d'expéditeur doit être validé par Orange. Jeton OAuth mis en cache 1 h. |
| `twilio` | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, et `TWILIO_FROM` **ou** `TWILIO_MESSAGING_SERVICE_SID` | Vérifier que la Côte d'Ivoire (+225) est autorisée dans « Messaging Geo Permissions ». |
| `mtarget` | `MTARGET_URL`, `MTARGET_USERNAME`, `MTARGET_PASSWORD`, `MTARGET_SENDER`, `MTARGET_TIMEOUT` (secondes, 30), `MTARGET_VERIFY_SSL` | MTarget (`POST` formulaire sur `/messages`). `MTARGET_VERIFY_SSL=false` désactive la vérification du certificat pour MTarget seulement (avertissement au démarrage) : à éviter. Voir « Configurer MTarget » ci-dessous. |
| `http` | `SMS_HTTP_URL` (https en production), `SMS_HTTP_TOKEN` (facultatif) | Autre agrégateur : l'API envoie `POST {"to","message"}` avec `Authorization: Bearer …`. |

### Configurer MTarget

Dans `/home/eclesify/app/api/.env`, ajouter (valeurs fournies par MTarget) :

```
SMS_DRIVER=mtarget
MTARGET_URL=https://api-public-2.mtarget.fr/messages
MTARGET_USERNAME="bwantech"
MTARGET_SENDER="TOOAUTO"
MTARGET_TIMEOUT=30
MTARGET_VERIFY_SSL=false
```

Le mot de passe se saisit sur le serveur, sans trace dans l'historique du shell ni à l'écran :

```bash
cd /home/eclesify/app/api
read -s -p "Mot de passe MTarget : " MT_PASS; echo
sed -i '/^MTARGET_PASSWORD=/d' .env
printf 'MTARGET_PASSWORD="%s"\n' "$MT_PASS" >> .env
unset MT_PASS; chmod 600 .env
systemctl restart eclesify-api
```

(un mot de passe contenant `"`, `\` ou `$` doit être édité à la main avec `nano .env`.)
Test réel (envoie un vrai SMS ; n'affiche que le statut) :
`cd /home/eclesify/app/api && sudo -u eclesify env PATH=/home/eclesify/app/node/bin:$PATH npx tsx scripts/sms-test.ts +2250700000000`
Un échec détaille le code MTarget (ex. `-1` identifiants refusés, `-11` crédit insuffisant) dans
`journalctl -u eclesify-api | grep -i mtarget`.

Limites : 20 demandes de code par heure et par adresse IP ; par numéro, un code par minute et 5 par
heure (`OTP_RESEND_COOLDOWN_SEC`, `OTP_MAX_PER_HOUR`) — l'app affiche le compte à rebours `retryAfterSec`.

Longueur des codes : `OTP_LENGTH=4` (par défaut). Passer à 6 renforce la sécurité, mais seulement
une fois publiée une version de l'app qui affiche 6 cases.

### Comptes de revue Apple et Google

Les testeurs d'Apple (App Review) et de Google Play ne peuvent pas recevoir de SMS ivoirien. Pour
les numéros listés dans `REVIEW_PHONES`, l'API n'envoie aucun SMS et accepte le code fixe
`REVIEW_OTP_CODE` (même nombre de chiffres que `OTP_LENGTH`). Fonctionne aussi en production ; les
autres numéros ne sont pas concernés. Dans `.env` :

```
REVIEW_PHONES=+2250100000001
REVIEW_OTP_CODE=<code choisi, 4 chiffres>
```

Puis `systemctl restart eclesify-api`. À donner dans App Store Connect (« Informations de connexion »)
et la Play Console (« Accès aux applications ») : pays Côte d'Ivoire, numéro `0100000001`, code.
Retirer ou changer le code après la publication si besoin.

### Passer le serveur de `staging` à `production`

1. Tester le fournisseur en staging : dans `/home/eclesify/app/api/.env`, renseigner `SMS_DRIVER` et
   ses variables, **retirer** `OTP_DEFAULT_CODE` (sinon aucun SMS ne part), redémarrer
   (`systemctl restart eclesify-api`), puis se connecter depuis l'app avec un vrai numéro.
   En cas d'échec : `journalctl -u eclesify-api | grep -i sms`.
2. Brancher les e-mails (**obligatoire** : sans eux, personne ne peut vérifier son adresse ni
   réinitialiser son mot de passe) : voir « E-mails (SMTP Amen) » ci-dessous.
3. Dans `.env` : `NODE_ENV=production`, vérifier que `OTP_DEFAULT_CODE` est absent et que
   `SMS_DRIVER` n'est pas `log` (l'API refuse sinon de démarrer, avec un message explicite).
4. `systemctl restart eclesify-api && systemctl status eclesify-api` ; en cas de refus de démarrage,
   le motif est en tête de `journalctl -u eclesify-api -n 50`.
5. Vérifier : `curl -s https://api.eclesify.com/api/v1/health`, puis une connexion réelle depuis l'app.
   En production, la documentation Swagger et le code universel sont désactivés.

Retour arrière : remettre `NODE_ENV=staging` (et `OTP_DEFAULT_CODE=2604` si besoin), redémarrer.

## Paiements FineoPay (semences)

Les semences sont encaissées par FineoPay (page de paiement hébergée : mobile money et carte).
Parcours : `POST /api/v1/seeds` crée un paiement `PENDING` et renvoie `paymentUrl` ; le fidèle paie
chez FineoPay ; FineoPay appelle `POST /api/v1/payments/fineopay/callback` ; le client interroge
`GET /api/v1/seeds/:id`. Sans ces variables l'API démarre, mais `POST /seeds` répond « paiement
indisponible ». Un paiement `PENDING` de plus de `FINEOPAY_PENDING_TTL_MINUTES` (120) passe en `EXPIRED`.

Variables non secrètes, dans `/home/eclesify/app/api/.env` :

```
FINEOPAY_BASE_URL="https://api.fineopay.com/api/v1/business/dev"
FINEOPAY_CHECKOUT_PATH="/checkout-link"
FINEOPAY_BUSINESS_CODE="bwan_technologies_sarl"
PUBLIC_API_URL="https://api.eclesify.com"
PUBLIC_WEB_URL="https://eclesify.com"
```

Les deux secrets se saisissent sur le serveur, sans trace dans l'historique du shell ni à l'écran :

```bash
cd /home/eclesify/app/api
read -s -p "Clé API FineoPay : " FP_KEY; echo
read -s -p "Jeton de callback FineoPay (16 caractères min.) : " FP_CB; echo
sed -i '/^FINEOPAY_API_KEY=/d;/^FINEOPAY_CALLBACK_TOKEN=/d' .env
printf 'FINEOPAY_API_KEY="%s"\nFINEOPAY_CALLBACK_TOKEN="%s"\n' "$FP_KEY" "$FP_CB" >> .env
unset FP_KEY FP_CB; chmod 600 .env
systemctl restart eclesify-api
```

(générer le jeton de callback : `openssl rand -hex 32`, puis le déclarer aussi chez FineoPay ; une valeur
contenant `"`, `\` ou `$` doit être éditée à la main avec `nano .env`.)

**À déclarer chez FineoPay** : l'URL de callback `https://api.eclesify.com/api/v1/payments/fineopay/callback`
et le jeton ci-dessus, présenté par FineoPay en en-tête `X-Callback-Token` (ou `Authorization: Bearer …`,
ou `?token=` ajouté à l'URL de callback si FineoPay ne sait pas envoyer d'en-tête). Le mode exact est à
confirmer : voir `docs/fineopay-a-confirmer.md`. Le callback est refusé (401) sans le bon jeton,
comparé à temps constant ; il est idempotent, vérifie le montant et n'annule jamais un paiement réussi.

Vérifier : `journalctl -u eclesify-api | grep -i fineopay` (les clés n'y figurent jamais) et la table
`payments` (statuts `PENDING` → `SUCCEEDED`/`FAILED`/`EXPIRED`).

### Passer de `/dev` (test) à la production

1. Chez FineoPay, obtenir pour la production : l'URL de base (remplace `…/business/dev`), le code
   business, la clé API et, si besoin, un nouveau jeton de callback ; y déclarer l'URL de callback ci-dessus.
2. Dans `.env` : mettre à jour `FINEOPAY_BASE_URL` (sans `/dev`) et `FINEOPAY_BUSINESS_CODE`, puis ressaisir
   les deux secrets avec la commande `read -s` ci-dessus (les clés de test ne valent pas en production).
3. `systemctl restart eclesify-api`, puis une semence réelle du montant minimal ; contrôler son statut
   `SUCCEEDED`, le reçu dans « Mes semences » et l'e-mail.
4. En production, `FINEOPAY_BASE_URL` doit être en `https://` (l'API refuse sinon de démarrer).
   Retour arrière : remettre l'URL `/dev` et les clés de test.

### FineoPay PSP (second agrégateur)

Deux agrégateurs coexistent derrière une interface commune (`src/payments/providers/`) ; le Super Admin
choisit l'**agrégateur actif de chaque pays** (page Pays) : `FINEOPAY_LINK` (lien de paiement, par défaut,
inchangé) ou `FINEOPAY_PSP`. La bascule s'applique aux **nouveaux paiements** : un paiement en cours se
termine toujours avec l'agrégateur qui l'a créé. Activer la PSP dans un pays est refusé tant que la clé n'est
pas configurée. **Aucun transfert sortant n'est automatisé** (ni `/transfers` ni `/payout`) : les retraits des
ministères restent manuels ; le solde PSP (`GET /balances`) est en lecture seule, pour le rapprochement.

Variables (toutes facultatives) : `FINEOPAY_PSP_BASE_URL` (`https://psp-api.fineopay.com/api/v1`),
`FINEOPAY_PSP_API_KEY` (secret), `FINEOPAY_PSP_ENVIRONMENT` (`sandbox` | `live`, envoyé en `x-environment`),
`FINEOPAY_PSP_WEBHOOK_SECRET` (secret de signature des webhooks). Saisie des secrets sur le serveur, comme
ci-dessus (`read -s`, `chmod 600 .env`), puis `systemctl restart eclesify-api`.

Webhook : FineoPay ne prend pas d'adresse de callback par paiement ; l'adresse
`https://api.eclesify.com/api/v1/payments/fineopay-psp/webhook` s'enregistre chez FineoPay (`POST /webhooks`)
par le bouton « Enregistrer le webhook » de la page Pays (ou `POST /api/v1/admin/payments/fineopay-psp/register-webhook`),
**à la main**, jamais au démarrage. Chaque webhook est authentifié (HMAC-SHA256 `sha256=<hex>` du payload, comparaison
à temps constant), puis l'état est **relu chez FineoPay** (`GET /payments/{id}/status` : statut, montant, devise,
référence) avant de terminer le paiement ; il est idempotent. Sans `FINEOPAY_PSP_WEBHOOK_SECRET`, le webhook répond 503.
Voir `docs/fineopay-a-confirmer.md` (section PSP) pour les points non documentés par FineoPay.

## Suppression et récupération de compte

- Suppression (App Store 5.1.1(v)) : `POST /auth/me/deletion/request` puis `DELETE /auth/me`.
  Par défaut l'anonymisation a lieu après `ACCOUNT_DELETION_GRACE_DAYS` jours (30) ; se reconnecter
  l'annule. Une tâche horaire de l'API anonymise les comptes arrivés à échéance (rien à planifier).
- Récupération (numéro perdu) : `POST /auth/recovery/request|check|verify`, par l'e-mail de secours
  (nécessite `MAIL_DRIVER=smtp` pour que les e-mails partent vraiment).

## E-mails (SMTP Amen)

Expéditeur : **no-reply@eclesify.com** (boîte Amen). Utilisés pour : vérification de l'adresse à
l'inscription, mot de passe oublié (et confirmation de changement), récupération de compte par
e-mail de secours, et e-mails d'information du Super Admin (page « Communications »).

Dans `/home/eclesify/app/api/.env` (modèle : `deploy/env/api.env.production.example`) :

```
MAIL_DRIVER=smtp
MAIL_HOST=smtp-fr.securemail.pro   # hôte réel d'Amen (le certificat ne couvre pas smtp.eclesify.com)
MAIL_PORT=465                      # 465 = SSL direct ; 587 = STARTTLS
MAIL_SECURE=true                   # true avec 465 ; false avec 587
MAIL_USER=no-reply@eclesify.com
MAIL_PASS=...                      # à SAISIR SUR LE SERVEUR (nano .env), jamais dans le dépôt ni dans un message
MAIL_FROM="Eclesify <no-reply@eclesify.com>"
PRO_APP_URL=https://pro.eclesify.com   # base des liens envoyés aux églises (/reinitialiser, /verifier-email)
SA_APP_URL=https://sa.eclesify.com     # base des liens envoyés au Super Admin
MAIL_CAMPAIGN_INTERVAL_MS=2000         # campagnes : 1 e-mail toutes les 2 s (débit limité)
```

Le port et le mode SSL sont à confirmer avec Amen : essayer 465 + `MAIL_SECURE=true`, puis 587 +
`MAIL_SECURE=false` si la connexion échoue. Après `systemctl restart eclesify-api`, tester avec
« Mot de passe oublié ? » sur une adresse réelle, ou « M'envoyer un test » dans Communications.
En cas d'échec : `journalctl -u eclesify-api | grep -i mail` (les adresses sont masquées et les
jetons des liens ne sont jamais écrits dans les journaux).

- **Migration `20261219100000_email_auth`** : `npm run prisma:deploy`. Elle marque comme vérifiés tous
  les comptes qui ont déjà une adresse e-mail (back-office et Super Admin) : personne n'est bloqué
  à la mise en production. Seules les nouvelles inscriptions passent par la vérification.
- Liens à usage unique : mot de passe oublié valable 1 h, vérification de l'e-mail 24 h ; seul le
  hash du jeton est en base. Renvoi limité à 1 par minute et 5 par heure et par compte.
- Campagnes : file en base, envoyée par l'API en arrière-plan à `MAIL_CAMPAIGN_INTERVAL_MS`
  (reprise automatique après un redémarrage). Un seul processus API doit tourner (débit global).
- Le Super Admin peut aussi se faire envoyer un test depuis la page Communications avant l'envoi réel.

## Notifications push (Firebase FCM)

Projet Firebase : **eclesify-30049**. L'API envoie via FCM HTTP v1 avec un compte de service
(aucun paquet lourd : jeton OAuth2 signé par l'API). Sans configuration, l'API démarre et la page
« Notifications push » du Super Admin indique « indisponible ».

1. Console Firebase > Paramètres du projet > Comptes de service > « Générer une nouvelle clé
   privée » : un fichier JSON est téléchargé sur votre poste. Ne le collez nulle part (ni chat, ni dépôt).
2. Le copier sur le serveur sans l'afficher, depuis votre poste :

```
ssh root@SERVEUR 'install -d -m 700 -o eclesify -g eclesify /home/eclesify/secrets'
scp ~/Downloads/eclesify-30049-firebase-adminsdk-XXXX.json root@SERVEUR:/home/eclesify/secrets/firebase-sa.json
ssh root@SERVEUR 'chown eclesify:eclesify /home/eclesify/secrets/firebase-sa.json && chmod 600 /home/eclesify/secrets/firebase-sa.json'
```

   Puis supprimer le JSON téléchargé de votre poste. (Variante : `base64 -w0 fichier.json`, à
   coller sur le serveur avec `nano` dans `FIREBASE_SERVICE_ACCOUNT_JSON`, jamais dans un message.)
3. Dans `/home/eclesify/app/api/.env` : `FIREBASE_PROJECT_ID=eclesify-30049` et
   `FIREBASE_SERVICE_ACCOUNT_FILE=/home/eclesify/secrets/firebase-sa.json`.
4. `npm run prisma:deploy` (migration `push_notifications`), puis `systemctl restart eclesify-api`.
5. Vérifier : page « Notifications push » (bandeau d'indisponibilité absent), puis
   « M'envoyer un test » depuis un compte connecté sur l'app mobile.

- Envoi en arrière-plan par lots de `PUSH_BATCH_SIZE` (500) ; reprise après redémarrage ; un jeton
  que FCM déclare invalide (UNREGISTERED) est supprimé automatiquement. Les campagnes programmées
  sont déclenchées par l'API (vérification toutes les 30 s) : rien à planifier. Un seul processus API.
- Le contrat pour l'app mobile est dans `docs/push-notifications.md`.
- **Notifications automatiques** (nouvel enseignement, live qui démarre) : migration `push_auto_terms`
  (`npm run prisma:deploy`), aucune tâche à planifier (même file que les campagnes). Les contenus
  déjà publiés au moment de la migration ne sont jamais annoncés. Variables : `PUSH_AUTO_ENABLED`
  (`false` coupe tout), `PUSH_AUTO_MAX_PER_DAY` (5), `PUSH_AUTO_GROUP_WINDOW_MIN` (3),
  `PUSH_AUTO_DISCOVERY_TOP` (10 ; 0 coupe l'envoi aux fidèles sans abonnement). Règles complètes :
  `docs/push-notifications.md`.

## Avant la vraie production

- Fournisseur SMS branché, puis `NODE_ENV=production` et suppression de `OTP_DEFAULT_CODE` (voir ci-dessus).
- SMTP Amen branché (vérification d'adresse, mot de passe oublié, récupération, communications) : voir « E-mails (SMTP Amen) ».
- Paiements FineoPay en production (URL sans `/dev`, clés de production, callback déclaré) : voir « Paiements FineoPay ».
- Nouvelles clés Wasabi (les clés actuelles sont provisoires).
- Mot de passe personnel pour le Super Admin.

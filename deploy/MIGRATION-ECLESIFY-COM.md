# Bascule vers eclesify.com (guide pas à pas)

À exécuter **en root** sur le serveur cPanel (185.215.167.87), dans l'ordre. Rien n'est coupé tant que l'étape 9 n'est pas faite : les anciennes adresses continuent de fonctionner pendant toute la préparation, et l'API de `api.3virgules.online` ne sera **jamais** redirigée.

| Nouvelle adresse | Ancienne | Rôle |
|---|---|---|
| `https://eclesify.com` | `front.3virgules.online` | site (landing + application web), liens `/s/<code>` |
| `https://www.eclesify.com` | — | 301 vers `https://eclesify.com` |
| `https://api.eclesify.com` | `api.3virgules.online` | API (l'ancienne reste active, sans redirection) |
| `https://pro.eclesify.com` | `pro.3virgules.online` | back-office des églises |
| `https://sa.eclesify.com` | `sa.3virgules.online` | console Super Admin |

Fichiers d'include fournis par le dépôt :

| Fichier | Destination (std **et** ssl) |
|---|---|
| `eclasify-back/deploy/apache/api-proxy.conf` | `…/userdata/{std,ssl}/2_4/eclesify/api.eclesify.com/eclesify-proxy.conf` **et** (inchangé) `…/api.3virgules.online/eclesify-proxy.conf` |
| `eclasify-web/deploy/apache/web-proxy.conf` (CSP, `/s/`, www → apex) | `…/eclesify.com/eclesify-web-proxy.conf` |
| `eclasify-back/deploy/apache/redirect-front.conf` | `…/front.3virgules.online/eclesify-redirect.conf` (étape 9) |
| `eclasify-back/deploy/apache/redirect-pro.conf` | `…/pro.3virgules.online/eclesify-redirect.conf` (étape 9) |
| `eclasify-back/deploy/apache/redirect-sa.conf` | `…/sa.3virgules.online/eclesify-redirect.conf` (étape 9) |

(`…` = `/etc/apache2/conf.d/userdata`.) `pro.` et `sa.` n'ont pas d'include : ce sont des dossiers statiques servis avec le `.htaccess` déployé par `deploy.sh`.

## 0. Préparation (poste de développement, puis serveur)

1. Commiter et pousser les trois dépôts modifiés (`eclasify-back`, `eclasify-web`, `eclasify-front` si besoin) : les scripts de déploiement font `git pull`.
2. Sur le serveur, vérifier que le DNS pointe bien ici (apex, www, api, pro, sa) :

```bash
for h in eclesify.com www.eclesify.com api.eclesify.com pro.eclesify.com sa.eclesify.com; do
  printf '%s -> ' "$h"; dig +short "$h" @8.8.8.8 | tr '\n' ' '; echo
done        # chacun doit répondre 185.215.167.87
```

3. Sauvegardes avant toute modification :

```bash
B=/root/backup-migration-$(date +%Y%m%d-%H%M); mkdir -p $B
cp -a /etc/apache2/conf.d/userdata $B/userdata
cp -p /home/eclesify/app/api/.env $B/api.env
cp -p /home/eclesify/app/web/.env $B/web.env
ls /home/eclesify/app/front/.env* 2>/dev/null     # note : un éventuel .env du back-office
echo "sauvegarde : $B"
```

## 1. Ajouter les domaines au compte cPanel « eclesify »

`eclesify.com` en domaine supplémentaire (addon), puis `api`, `pro`, `sa` en sous-domaines, avec les dossiers attendus par `deploy.sh` :

```bash
uapi --user=eclesify AddonDomain addaddondomain \
  newdomain=eclesify.com subdomain=eclesify-com dir=public_html/eclesify.com
for s in api pro sa; do
  uapi --user=eclesify SubDomain addsubdomain \
    domain=$s rootdomain=eclesify.com dir=public_html/$s.eclesify.com
done
# Vérification
uapi --user=eclesify DomainInfo domains_data format=hash | grep -E 'domain:|documentroot:' | grep -i eclesify.com
ls -d /home/eclesify/public_html/*.eclesify.com /home/eclesify/public_html/eclesify.com
```

Variante par WHM si `uapi` refuse : `whmapi1 create_domain domain=eclesify.com username=eclesify docroot=/home/eclesify/public_html/eclesify.com`, ou l'écran **WHM > Account Functions > Create a New Domain** (puis « Subdomains » du compte pour `api`, `pro`, `sa`). `www.eclesify.com` est ajouté automatiquement comme alias du vhost `eclesify.com`.

Les domaines `*.3virgules.online` **restent** dans le compte (ne rien supprimer).

## 2. Certificats (AutoSSL)

```bash
/usr/local/cpanel/bin/autossl_check --user=eclesify
# Vérification : les cinq noms doivent figurer dans le certificat
for h in eclesify.com www.eclesify.com api.eclesify.com pro.eclesify.com sa.eclesify.com; do
  printf '%s : ' $h
  echo | openssl s_client -servername $h -connect $h:443 2>/dev/null | openssl x509 -noout -issuer -enddate | tr '\n' ' '; echo
done
```

Si un nom manque : attendre que le DNS soit propagé, relancer `autossl_check`, puis consulter **WHM > Manage AutoSSL > Logs**.

## 3. Includes Apache des nouveaux domaines (l'ancien reste en place)

```bash
API=/home/eclesify/app/api/deploy/apache
WEB=/home/eclesify/app/web/deploy/apache
UD=/etc/apache2/conf.d/userdata
# (git pull préalable pour récupérer les fichiers)
sudo -u eclesify -H git -C /home/eclesify/app/api pull --ff-only
sudo -u eclesify -H git -C /home/eclesify/app/web pull --ff-only
for v in std ssl; do
  for d in api.eclesify.com eclesify.com api.3virgules.online; do mkdir -p $UD/$v/2_4/eclesify/$d; done
  cp $API/api-proxy.conf $UD/$v/2_4/eclesify/api.eclesify.com/eclesify-proxy.conf
  cp $API/api-proxy.conf $UD/$v/2_4/eclesify/api.3virgules.online/eclesify-proxy.conf   # transition : même proxy, SANS redirection
  cp $WEB/web-proxy.conf $UD/$v/2_4/eclesify/eclesify.com/eclesify-web-proxy.conf
done
/scripts/rebuildhttpdconf && apachectl -t && /scripts/restartsrv_httpd
```

Vérification rapide (l'API tourne encore avec l'ancien `.env`, c'est normal) :

```bash
curl -s https://api.eclesify.com/api/v1/health; echo
curl -sI https://eclesify.com/ | head -3
curl -sI https://www.eclesify.com/explorer?x=1 | grep -iE '^(HTTP|location)'   # 301 -> https://eclesify.com/explorer?x=1
```

## 4. Variables d'environnement (sans afficher de secret)

Fonction utilitaire (remplace ou ajoute `CLE=valeur`, n'affiche jamais le fichier) :

```bash
setenv() { f="$1"; k="$2"; v="$3"; sed -i "/^$k=/d" "$f"; printf '%s=%s\n' "$k" "$v" >> "$f"; }
```

**API** (`/home/eclesify/app/api/.env`) :

```bash
E=/home/eclesify/app/api/.env
setenv $E PUBLIC_API_URL        https://api.eclesify.com
setenv $E PUBLIC_SHARE_BASE_URL https://eclesify.com/s
setenv $E CORS_ORIGINS "https://eclesify.com,https://pro.eclesify.com,https://sa.eclesify.com,https://front.3virgules.online,https://pro.3virgules.online,https://sa.3virgules.online"
chown eclesify: $E; chmod 600 $E        # reprendre les droits d'origine si différents
# Facultatif (voir « Points à décider ») : expéditeur des e-mails
# grep -c '3virgules' $E   # si > 0, une valeur (ex. MAIL_FROM) utilise encore l'ancien domaine
grep -E '^(PUBLIC_API_URL|PUBLIC_SHARE_BASE_URL|CORS_ORIGINS)=' $E     # valeurs publiques : affichage sûr
```

**Site** (`/home/eclesify/app/web/.env`, intégrées à la compilation : relancer `deploy.sh` du site) :

```bash
E=/home/eclesify/app/web/.env
setenv $E NEXT_PUBLIC_API_URL  https://api.eclesify.com/api/v1
setenv $E NEXT_PUBLIC_SITE_URL https://eclesify.com
setenv $E NEXT_PUBLIC_PRO_URL  https://pro.eclesify.com
# API_INTERNAL_URL (http://127.0.0.1:3600/api/v1) ne change pas.
chown eclesify: $E
grep -E '^NEXT_PUBLIC_(API|SITE|PRO)_URL=' $E
```

**Back-office / console** : l'adresse de l'API est injectée au build par `API_URL` (`VITE_API_URL`) ; le nouveau défaut de `deploy.sh` est `https://api.eclesify.com/api/v1`. Si le serveur avait un `.env` du dossier `front/` définissant `VITE_API_URL` (voir l'étape 0), le corriger de la même façon.

Tableau récapitulatif :

| Variable | Où | Nouvelle valeur |
|---|---|---|
| `PUBLIC_API_URL` | API `.env` | `https://api.eclesify.com` |
| `PUBLIC_SHARE_BASE_URL` | API `.env` | `https://eclesify.com/s` |
| `CORS_ORIGINS` | API `.env` | 3 nouvelles origines + 3 anciennes (transition) |
| `NEXT_PUBLIC_API_URL` | site `.env` | `https://api.eclesify.com/api/v1` |
| `NEXT_PUBLIC_SITE_URL` | site `.env` | `https://eclesify.com` (canonique, sitemap, robots, Open Graph, origine du BFF) |
| `NEXT_PUBLIC_PRO_URL` | site `.env` | `https://pro.eclesify.com` |
| `API_URL` | environnement de `deploy.sh` du back | `https://api.eclesify.com/api/v1` (nouveau défaut du script) |
| `MAIL_FROM` | API `.env` | à décider (domaine d'expédition) |

## 5. Déploiements

```bash
# API + back-office + console (dossiers pro.eclesify.com / sa.eclesify.com) puis redémarrage de l'API
bash /home/eclesify/app/api/deploy/scripts/deploy.sh && systemctl restart eclesify-api
systemctl status eclesify-api --no-pager | head -5
# Site (reconstruit avec les nouvelles NEXT_PUBLIC_*)
bash /home/eclesify/app/web/deploy/scripts/deploy.sh
systemctl status eclesify-web --no-pager | head -5
```

## 6. CORS Wasabi (bucket `baobaa`)

`put-bucket-cors` **remplace** toute la configuration : sauvegarder d'abord, et vérifier que la règle `jerelais-upload` actuelle est bien identique à celle ci-dessous (elle sert un autre projet, ne pas la modifier).

```bash
EP=https://s3.us-central-1.wasabisys.com
aws s3api get-bucket-cors --bucket baobaa --endpoint-url $EP --profile wasabi > /root/wasabi-cors-avant.json
cat > /root/wasabi-cors.json <<'EOF'
{
  "CORSRules": [
    {"ID":"jerelais-upload","AllowedHeaders":["*"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedOrigins":["https://jerelais.com","https://www.jerelais.com"],"ExposeHeaders":["ETag"],"MaxAgeSeconds":3000},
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
EOF
# Comparer avec l'existant (s'il y a d'autres règles que ces deux-là, les ajouter avant d'appliquer)
python3 -c "import json;[print(r['ID']) for r in json.load(open('/root/wasabi-cors-avant.json'))['CORSRules']]"
aws s3api put-bucket-cors --bucket baobaa --cors-configuration file:///root/wasabi-cors.json --endpoint-url $EP --profile wasabi
aws s3api get-bucket-cors --bucket baobaa --endpoint-url $EP --profile wasabi | head -30
```

## 7. Vérifications des nouvelles adresses

```bash
curl -s  https://api.eclesify.com/api/v1/health; echo
curl -s  "https://api.eclesify.com/socket.io/?EIO=4&transport=polling" | head -c 60; echo       # 0{"sid":…
curl -sI https://eclesify.com/ | grep -iE '^(HTTP|content-security-policy)' | cut -c1-200      # CSP avec api.eclesify.com
curl -s  https://eclesify.com/robots.txt                                                        # Host/Sitemap : eclesify.com
curl -s  https://eclesify.com/sitemap.xml | head -c 300; echo
curl -s  https://eclesify.com/ | grep -oE '<link rel="canonical"[^>]*>|property="og:url"[^>]*>'
curl -sI https://pro.eclesify.com/ | head -3
curl -sI https://sa.eclesify.com/ | head -3
# CORS de l'API depuis la nouvelle origine
curl -sI -H 'Origin: https://pro.eclesify.com' https://api.eclesify.com/api/v1/health | grep -i access-control-allow-origin
# Liens de partage : créer un partage depuis l'app/site, puis ouvrir https://eclesify.com/s/<code>
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://eclesify.com/s/inexistant    # 404 text/html (page « introuvable »)
curl -s  https://eclesify.com/s/<code> | grep -o 'og:url[^>]*'                                  # content="https://eclesify.com/s/<code>"
# Ancienne adresse de l'API : répond toujours normalement (PAS de redirection)
curl -s -o /dev/null -w '%{http_code}\n' https://api.3virgules.online/api/v1/health            # 200
curl -s -o /dev/null -w '%{http_code}\n' https://api.3virgules.online/s/<code>                 # 200 (anciens liens)
```

Ne passer à l'étape 9 que si tout est correct (y compris une connexion réelle sur `https://eclesify.com`, `pro.` et `sa.`).

## 8. App mobile

Publier une version de l'app dont `_prodApiUrl` est `https://api.eclesify.com/api/v1` (déjà dans le code). Les versions installées continuent d'appeler `api.3virgules.online` : **garder ce relais tant que ces versions sont utilisées** (suivre les appels dans les journaux Apache de l'ancien domaine : `/var/log/apache2/domlogs/api.3virgules.online*`).

## 9. Redirections 301 des anciens domaines (site, back-office, console)

Seulement une fois les nouvelles adresses validées. L'ancien relais du site (`eclesify-web-proxy.conf`) est retiré de `front.3virgules.online`. **Ne rien toucher à `api.3virgules.online`.**

```bash
R=/home/eclesify/app/api/deploy/apache
UD=/etc/apache2/conf.d/userdata
for v in std ssl; do
  rm -f $UD/$v/2_4/eclesify/front.3virgules.online/eclesify-web-proxy.conf
  for s in front pro sa; do
    mkdir -p $UD/$v/2_4/eclesify/$s.3virgules.online
    cp $R/redirect-$s.conf $UD/$v/2_4/eclesify/$s.3virgules.online/eclesify-redirect.conf
  done
done
/scripts/rebuildhttpdconf && apachectl -t && /scripts/restartsrv_httpd

# Vérifications : 301, chemin et paramètres conservés
curl -sI 'https://front.3virgules.online/t/abc?x=1&y=2' | grep -iE '^(HTTP|location)'   # 301 -> https://eclesify.com/t/abc?x=1&y=2
curl -sI 'https://pro.3virgules.online/organisations?a=b' | grep -iE '^(HTTP|location)'  # 301 -> https://pro.eclesify.com/organisations?a=b
curl -sI 'https://sa.3virgules.online/'                  | grep -iE '^(HTTP|location)'   # 301 -> https://sa.eclesify.com/
curl -sI 'http://front.3virgules.online/'                | grep -iE '^(HTTP|location)'   # 301 aussi en http
curl -s -o /dev/null -w '%{http_code}\n' https://api.3virgules.online/api/v1/health       # 200, PAS de redirection
```

Conséquence à annoncer : les sessions des fidèles (cookies du site) et des administrateurs (stockage du navigateur) sont liées à l'origine : une reconnexion sera demandée sur les nouvelles adresses.

Plus tard (après plusieurs semaines) : retirer les anciennes origines de `CORS_ORIGINS` et de la règle Wasabi `eclesify-hls-lecture`, puis, quand plus aucune version de l'app ne l'appelle, remplacer le relais de `api.3virgules.online` par une redirection.

## 10. Retour arrière

Tant que l'étape 9 n'est pas faite, rien ne dépend des nouvelles adresses côté utilisateurs : il suffit de laisser les anciennes en service. Pour revenir complètement en arrière :

```bash
B=/root/backup-migration-AAAAMMJJ-HHMM        # dossier de l'étape 0
UD=/etc/apache2/conf.d/userdata
# 1. Includes Apache (restaure aussi les relais/redirections d'avant)
for v in std ssl; do rm -rf $UD/$v/2_4/eclesify && cp -a $B/userdata/$v/2_4/eclesify $UD/$v/2_4/eclesify; done   # uniquement le compte eclesify
/scripts/rebuildhttpdconf && apachectl -t && /scripts/restartsrv_httpd
# 2. Variables d'environnement
cp -p $B/api.env /home/eclesify/app/api/.env
cp -p $B/web.env /home/eclesify/app/web/.env
# 3. Rebâtir avec les anciennes adresses : repasser API_URL (ancien) puis déployer
#    (git checkout du commit précédent dans api/, web/, front/ si les dépôts ont déjà été mis à jour)
API_URL=https://api.3virgules.online/api/v1 WEB_PRO=/home/eclesify/public_html/pro.3virgules.online WEB_SA=/home/eclesify/public_html/sa.3virgules.online \
  bash /home/eclesify/app/api/deploy/scripts/deploy.sh && systemctl restart eclesify-api
bash /home/eclesify/app/web/deploy/scripts/deploy.sh
# 4. CORS Wasabi : remettre l'ancien contenu
aws s3api put-bucket-cors --bucket baobaa --cors-configuration file:///root/wasabi-cors-avant.json \
  --endpoint-url https://s3.us-central-1.wasabisys.com --profile wasabi
```

(`get-bucket-cors` renvoie `{"CORSRules": […]}` : le fichier sauvegardé est directement réutilisable.) Les domaines `eclesify.com` peuvent rester dans cPanel ; pour les retirer : `uapi --user=eclesify SubDomain delsubdomain domain=pro.eclesify.com` (idem `sa`, `api`) puis `uapi --user=eclesify AddonDomain deladdondomain domain=eclesify.com subdomain=eclesify-com`.

## Annexes

### Liens de partage `/s/<code>`

`https://eclesify.com/s/<code>` est servi par Apache, qui relaie `/s/` vers l'API locale (`127.0.0.1:3600/s/`) avant le relais du site (`web-proxy.conf`) : même page, mêmes comptages d'ouverture, adresse IP transmise par `X-Forwarded-For` comme sur l'API. `PUBLIC_SHARE_BASE_URL=https://eclesify.com/s` fait générer ces liens par l'API. Les anciens `api.3virgules.online/s/<code>` (et `api.eclesify.com/s/<code>`) continuent de fonctionner. La CSP de la page de partage est reposée par `<Location "/s/">` (voir `web-proxy.conf`).

### Liens universels (iOS/Android) : non configurés aujourd'hui

Aucun `associatedDomains`, `apple-app-site-association`, `assetlinks.json` ni intent-filter `https` n'existent : l'app n'ouvre que le schéma `eclesify://app` (page de partage avec bouton « Ouvrir dans l'app »). Pour de vrais liens universels sur `eclesify.com/s/…` il faudrait :

- iOS : entitlement `com.apple.developer.associated-domains` = `applinks:eclesify.com` dans le projet Xcode, et servir `https://eclesify.com/.well-known/apple-app-site-association` (JSON, `Content-Type: application/json`, sans redirection) avec `appID` = `<TeamID>.<bundle id>` et `paths: ["/s/*"]` ;
- Android : dans `AndroidManifest.xml`, un `<intent-filter android:autoVerify="true">` avec `<data android:scheme="https" android:host="eclesify.com" android:pathPrefix="/s/"/>`, et servir `https://eclesify.com/.well-known/assetlinks.json` avec le nom de package et l'empreinte SHA-256 du certificat de signature (Play App Signing) ;
- ces deux fichiers doivent être servis par Apache depuis `/home/eclesify/public_html/eclesify.com/.well-known/` (le `ProxyPass /.well-known !` du relais les laisse à Apache) ;
- le routeur de l'app gère déjà `/s/:code`.

Le Team ID Apple, le bundle id et l'empreinte de signature sont à fournir : voir « Points à décider ».

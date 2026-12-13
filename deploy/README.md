# Déploiement d'Eclesify (serveur cPanel/WHM)

Serveur partagé avec d'autres projets : Eclesify vit dans **son propre compte cPanel `eclesify`**, sans toucher aux autres comptes ni à la configuration globale.

| Élément | Choix |
|---|---|
| Compte cPanel | `eclesify` (domaine principal `front.3virgules.online`, domaines supplémentaires `pro`, `sa`, `api`) |
| Application | `/home/eclesify/app/` : `api/` (eclasify-back), `front/` (eclasify-front), `node/` (Node 22 local), `backups/` |
| Base | PostgreSQL 14 du serveur, base et utilisateur `eclesify` dédiés |
| API | service systemd `eclesify-api`, écoute **uniquement** sur `127.0.0.1:3600` |
| Relais Apache | fichier « include » cPanel `apache/api-proxy.conf` sur `api.3virgules.online` |
| HTTPS | AutoSSL de cPanel (Let's Encrypt), renouvelé automatiquement |

| Domaine | Contenu | Dossier web |
|---|---|---|
| `front.3virgules.online` | Landing page (page d'attente) | `/home/eclesify/public_html` |
| `pro.3virgules.online` | Back-office des églises | dossier du domaine dans le compte |
| `sa.3virgules.online` | Console Super Admin (même application, espace déduit du domaine) | dossier du domaine dans le compte |
| `api.3virgules.online` | API (relais vers le port local) | — |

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

## Commandes utiles

| Besoin | Commande |
|---|---|
| État de l'API | `systemctl status eclesify-api` |
| Journaux de l'API | `journalctl -u eclesify-api -f` |
| Redémarrer l'API | `systemctl restart eclesify-api` |
| Certificats | `/usr/local/cpanel/bin/autossl_check --user=eclesify` |
| Sauvegardes | `ls /home/eclesify/app/backups` |
| Pochettes manquantes (après la mise à jour qui les introduit) | `cd /home/eclesify/app/api && sudo -u eclesify env PATH=/home/eclesify/app/node/bin:$PATH npm run media:thumbnails` |

## Avant la vraie production

- Fournisseur SMS branché, puis `NODE_ENV=production` et suppression de `OTP_DEFAULT_CODE`.
- Nouvelles clés Wasabi (les clés actuelles sont provisoires).
- Mot de passe personnel pour le Super Admin.

# Notifications push (Firebase Cloud Messaging)

Contrat de l'API pour l'app mobile. Préfixe `/api/v1`, jeton d'accès (Bearer) obligatoire.

## Appareils

### `POST /me/devices`
Enregistre l'appareil du fidèle connecté. Idempotent par jeton : à appeler à la connexion, à chaque
lancement de l'app et quand FCM renouvelle le jeton. Un jeton déjà connu d'un autre compte change de
propriétaire. 10 appareils au maximum par fidèle (les plus anciens sont retirés).

```json
{ "token": "<jeton FCM>", "platform": "ios", "locale": "fr", "appVersion": "1.4.0" }
```
- `platform` : `ios` ou `android`. `locale` : `fr` ou `en` (langue de l'app). `appVersion` : facultatif.
- Réponse 200 : `{ "id", "platform", "locale", "appVersion" }`.
- Le champ « dernière activité » (`lastSeenAt`) est mis à jour à chaque appel : il sert aux
  audiences « actifs / inactifs depuis N jours » du Super Admin.

### `DELETE /me/devices/:token`
À la déconnexion (jeton encodé dans l'URL). 204, même si le jeton est inconnu ; sans effet sur le
jeton d'un autre fidèle.

### `GET /me/push` · `PUT /me/push`
Préférence « recevoir les notifications » : `{ "enabled": true|false, "companion": { "popular": true|false,
"testimony": true|false } }`. À `enabled: false`, aucune campagne n'est envoyée à ce fidèle (ses appareils
restent enregistrés). `PUT` accepte l'un ou l'autre champ (absent : inchangé) et renvoie l'état complet ;
`companion` règle type par type les notifications d'accompagnement (voir plus bas). `GET` renvoie
aussi `lastPublicationAt` (ISO ou null) : dernière notification de publication (message, direct) reçue
par le fidèle ; l'app ne programme pas de suggestion dans les 24 h qui suivent.

## Données reçues (`data` du message FCM)

Toutes les valeurs sont du texte.

| Clé          | Valeur                                                                 |
|--------------|------------------------------------------------------------------------|
| `type`       | `campaign` (console Super Admin), `teaching` ou `live` (automatiques)  |
| `route`      | lien d'ouverture interne (absent si la notification n'ouvre rien)      |
| `campaignId` | identifiant de la campagne (absent pour un envoi de test)              |

Le titre et le texte (déjà personnalisés avec le prénom/nom) sont dans `notification` ; l'image
éventuelle (https) aussi.

### Routes (`route`)
Format `eclesify://app/<chemin>`, ouvert par le routeur de l'app :

| Destination      | Route                           |
|------------------|---------------------------------|
| Enseignement     | `eclesify://app/t/<id>`         |
| Série            | `eclesify://app/series/<id>`    |
| Église (org)     | `eclesify://app/home/org/<slug>`|
| Live             | `eclesify://app/live/<id>`      |
| Demandes de prière | `eclesify://app/prayers`      |
| Mur de prière    | `eclesify://app/prayer-wall`    |
| Accueil          | `eclesify://app/home`           |

## Notifications automatiques

Créées par le serveur, sans action humaine ; `type` vaut `teaching` ou `live`, `route` ouvre
directement le contenu, `campaignId` est présent (comptage des ouvertures via `POST /push/opened`).
Titre et texte suivent la langue de l'appareil (`locale` : `fr` par défaut, ou `en`).

| Événement | Titre (fr) | Texte | `route` |
|-----------|------------|-------|---------|
| Enseignement visible | « Nouveau message de {église} » | « {titre} — {pasteur} » | `eclesify://app/t/<id>` |
| Plusieurs messages de la même église en quelques minutes | « 3 nouveaux messages de {église} » | titres séparés par « · » | `eclesify://app/home/org/<slug>` |
| Live qui démarre | « {église} est en direct » | titre du live | `eclesify://app/live/<id>` |

**Déclenchement.** La file push parcourt la base toutes les 30 s (aucun hook dans la publication,
qui n'est donc jamais ralentie).
- Enseignement : publié, non masqué, média prêt, ministère vérifié et date de publication atteinte
  (publication immédiate, programmée ou validée par l'église mère), devenu visible depuis moins de
  48 h. Il est annoncé une seule fois (colonne `auto_pushed_at`, prise atomique). On attend
  `PUSH_AUTO_GROUP_WINDOW_MIN` minutes (3) après la publication pour regrouper une série.
- Live : statut « en direct », validé par Eclesify, non masqué, passé en direct (ou validé) depuis
  moins de 2 h ; envoi dans la minute. Une seule fois par live.

**Qui reçoit.**
1. Les fidèles qui suivent le ministère, la branche (pour un live du ministère entier : une
   branche quelconque du ministère) ou le prédicateur (enseignements) : `pushEnabled` vrai, compte
   actif, au moins un appareil.
2. Les fidèles qui ne suivent **aucun** ministère, branche ni prédicateur : seulement si le ministère
   (ou le prédicateur) fait partie des `PUSH_AUTO_DISCOVERY_TOP` (10) plus suivis (abonnés du
   ministère + de ses branches ; abonnés du prédicateur), et au plus **une** notification de ce
   type par fidèle sur 24 h glissantes. `PUSH_AUTO_DISCOVERY_TOP=0` désactive cet envoi.

**Anti-spam.**
- Une publication n'est envoyée qu'une fois par fidèle, même s'il suit l'église ET le pasteur
  (un fidèle ayant plusieurs messages à recevoir reçoit une notification regroupée).
- Plafond : `PUSH_AUTO_MAX_PER_DAY` (5) automatiques par fidèle sur 24 h glissantes, découverte comprise.
- Les campagnes manuelles du Super Admin ne comptent pas dans le plafond.
- `PUSH_AUTO_ENABLED=false` coupe tout (défaut : actif, sauf `NODE_ENV=test`).

**App mobile (lives).** `live_alerts.dart` affiche déjà en local « {église} est en direct » (temps réel,
app ouverte) et un rappel 10 min avant. Le push serveur couvre l'app fermée ; il n'envoie pas de
rappel avant l'heure, donc pas de doublon sur ce point. Au démarrage, l'app doit ignorer la notification
locale d'un live dont l'id figure dans la route `eclesify://app/live/<id>` d'un push déjà reçu (ou
afficher le push seul au premier plan).

Historique Super Admin : badge « Automatique » et filtre Toutes / Manuelles / Automatiques
(`GET /admin/push/campaigns?kind=manual|auto`) ; champ `kind` : `MANUAL`, `AUTO`, `AUTO_DISCOVERY`,
`COMPANION`.

## Notifications d'accompagnement

Envoyées même quand personne ne publie, sans action du Super Admin. Deux moteurs se partagent les
jours (date locale, jours depuis le 1er janvier 1970) pour qu'un fidèle en reçoive au plus une par jour :

- **Serveur, jours impairs** (`src/push/push-companion.*`, campagnes `COMPANION`) :
  - `popular` — « Le plus écouté cette semaine à {église} » : église ou serviteur suivi, message pas
    encore écouté ;
  - `testimony` — « Ce message a touché des vies » : nouveaux témoignages publiés sur un message écouté
    jusqu'au bout.
- **App, un jour pair sur deux** (`lib/core/push/companion_*.dart`, notifications locales, sans compte ni
  réseau) : « Reprendre » (message commencé il y a 1 à 7 jours) et « Pour ce que vous vivez » (les besoins
  restent sur le téléphone ; le texte ne les nomme pas).

Règles communes : heure tirée au hasard (mais stable pour un fidèle et un jour) dans 7 h – 9 h,
12 h – 14 h ou 18 h – 20 h ; jamais deux fois le même contenu ; tirage pondéré par le taux d'ouverture
de chaque type (un type jamais ouvert devient rare) ; chaque type se coupe dans Profil → Notifications →
Suggestions. Côté serveur en plus : fuseau du pays du fidèle, `PUSH_COMPANION_MAX_PER_WEEK` (2) par
semaine, rien dans les 24 h qui suivent une notification de publication, un envoi par fidèle et par jour
(table `push_companion_sends`). `PUSH_COMPANION_ENABLED=false` coupe le moteur serveur (défaut : actif,
sauf `NODE_ENV=test`).

Côté app en plus : rien dans les 24 h qui suivent une notification de publication (date notée sur le
téléphone quand un push est reçu app ouverte ou touché, et `lastPublicationAt` de `GET /me/push`), rien
si le téléphone refuse les notifications, et rien pendant que l'app est ouverte.

### Mesure

- `POST /push/companion-stats` (public, 10 par minute) : compteurs anonymes de l'app, sans compte, sans
  contenu ni besoin. `{ "platform": "ios"|"android", "items": [{ "date": "AAAA-MM-JJ", "type":
  "resume"|"needs", "sent": 0-5, "opened": 0-5 }] }` (62 lignes au plus ; dates des 30 derniers jours).
  Ajoutés à la table `push_companion_app_stats` (jour, type, plateforme).
- `GET /admin/push/companion-stats?days=30` (Super Admin, 1 à 90 jours) : `{ days, types: [{ type, source:
  "server"|"app", sent, opened, rate }] }`. Serveur : un envoi par ligne `push_companion_sends`, ouvert si
  le fidèle a ouvert la campagne. Console : Notifications push → Suggestions automatiques.

## Acceptation des CGU et de la politique de confidentialité

`POST /auth/otp/verify` accepte le champ facultatif `acceptTerms` (booléen) :
```json
{ "country": "CI", "phone": "0700000000", "code": "1234", "acceptTerms": true }
```
- Création du compte (première connexion) avec `acceptTerms: true` : `termsAcceptedAt` (date) et
  `termsVersion` sont enregistrés. Compte existant sans acceptation enregistrée : enregistrée de
  la même façon. Compte l'ayant déjà : date conservée.
- **Non obligatoire côté API** : le site et les anciennes versions de l'app ne l'envoient pas, et
  la connexion reste possible. C'est l'app (case à cocher avant la demande du code) qui l'impose ;
  elle doit envoyer `acceptTerms: true`.

## Ouverture d'une notification

### `POST /push/opened`
À appeler quand le fidèle touche la notification (si `campaignId` est présent) :
```json
{ "campaignId": "<uuid>" }
```
Réponse 200 `{ "recorded": true|false }` (une seule ouverture comptée par fidèle et par campagne ;
404 si la campagne n'existe pas). Alimente le compteur « ouverts » de l'historique.

## Côté serveur (résumé)
- Variables : `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_FILE` ou `FIREBASE_SERVICE_ACCOUNT_JSON`
  (voir `deploy/README.md`). Pilote `log` en développement et en tests : aucun appel réel.
- Jetons déclarés invalides par FCM (`UNREGISTERED`, ou `INVALID_ARGUMENT` visant le jeton) : supprimés.
- Console Super Admin : `GET /admin/push/status|cities`, `POST /admin/push/audience|test`,
  `POST|GET /admin/push/campaigns` (`?kind=manual|auto`), `GET /admin/push/campaigns/:id`, `POST /admin/push/campaigns/:id/cancel`.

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
Préférence « recevoir les notifications » : `{ "enabled": true|false }`. À `false`, aucune campagne
n'est envoyée à ce fidèle (ses appareils restent enregistrés).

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
(`GET /admin/push/campaigns?kind=manual|auto`) ; champ `kind` : `MANUAL`, `AUTO`, `AUTO_DISCOVERY`.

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

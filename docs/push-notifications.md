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
| `type`       | `campaign` (notification envoyée depuis la console Super Admin)        |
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
  `POST|GET /admin/push/campaigns`, `GET /admin/push/campaigns/:id`, `POST /admin/push/campaigns/:id/cancel`.

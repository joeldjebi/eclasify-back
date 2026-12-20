# API des demandes de prière et du mur de prière

Contrat destiné aux clients (app mobile, site, back-office). Préfixe `/api/v1`. Authentification : `Authorization: Bearer <jeton>` sauf mention « public ». Langue des messages et libellés : `?lang=fr|en` ou `Accept-Language` (français par défaut). Les erreurs ont la forme habituelle `{ statusCode, errorCode, message, ... }` (message convivial traduit).

## Principes de confidentialité

- Le texte d'une demande privée est **chiffré en base** (AES-256-GCM, clé `PRAYER_ENCRYPTION_KEY`). Il n'est jamais écrit en clair en base ni dans les journaux.
- Seuls peuvent lire une demande : le fidèle auteur, et les membres de l'église destinataire autorisés par la visibilité (voir « Rôles »). **Chaque lecture est inscrite au journal d'audit** (`prayer.read` pour un détail, `prayer.preview` pour chaque aperçu de liste).
- **Le Super Admin ne voit jamais le contenu** d'une demande privée (403) ; il n'a que des statistiques globales et, pour le mur, le texte public.
- Aucun export. Une demande anonyme n'expose ni nom, ni numéro, ni photo (l'église voit « Un fidèle »). Le numéro n'est transmis que si `contactMe` est vrai.

## Rôles côté église

| Niveau | Qui | Droits |
|---|---|---|
| ADMIN | `ORG_ADMIN`, `BRANCH_ADMIN` de l'église (sur n'importe quelle branche) | toutes les demandes, « Confier à », validation du mur |
| TEAM | nouveau rôle `PRAYER_TEAM` (« Équipe de prière ») | seulement les demandes `visibility = PRAYER_TEAM` ; ne valide pas le mur ; aucun autre accès au back-office (statistiques, branches, etc.) |
| aucun | tout autre utilisateur, Super Admin compris | 403 |

Le rôle `PRAYER_TEAM` s'attribue par `POST /branches/:branchId/members` (`role: "PRAYER_TEAM"`), comme les autres rôles. `GET /organizations/mine` renvoie ce rôle dans `roles` ; le back-office n'affiche alors que « Prières ».

## Fidèle (connecté)

### `GET /me/prayer-requests/churches`
Églises vérifiées que le fidèle suit : `{ items: [{ id, name, slug }] }` (destinataires proposés ; la première est le choix par défaut). Les sujets viennent de `GET /catalog/needs` (champ `slug`) ; « Autre » = pas de sujet.

### `POST /me/prayer-requests`
Corps :

| Champ | Type | Règle |
|---|---|---|
| `organizationId` | uuid | église **vérifiée** (404 sinon) |
| `needSlug` | string \| null | slug d'un besoin actif, ou absent / `null` / `"other"` pour « Autre » (400 si inconnu) |
| `text` | string | 3 à **500** caractères |
| `visibility` | `PASTOR_ONLY` (défaut) \| `PRAYER_TEAM` | qui peut lire |
| `anonymous` | bool (défaut false) | l'église voit « Un fidèle » |
| `contactMe` | bool (défaut false) | **400 si `anonymous` est vrai** ; exige `contactChannel` ; exige un numéro sur le profil |
| `contactChannel` | `CALL` \| `WHATSAPP` | si `contactMe` |
| `shareOnWall` | bool (défaut false) | publier aussi une version sur le mur |
| `wallText` | string ≤ **280** | version publique. Si absent, le texte est repris tel quel s'il fait ≤ 280 caractères, sinon 400 |
| `wallAnonymous` | bool | « Anonyme » sur le mur (défaut : valeur de `anonymous`) |

Réponse `201` :

```json
{ "id": "uuid", "status": "RECEIVED", "createdAt": "…",
  "wallPost": { "id": "uuid", "status": "PENDING" } ,
  "distress": false, "helpLines": [] }
```

- **`distress: true`** si le texte évoque le suicide ou l'automutilation (listes FR et EN dans `src/prayer/prayer-rules.ts`). Le client affiche alors avec douceur un message d'aide. `helpLines` : numéros d'aide du pays du fidèle (sinon du pays de l'église), saisis par le Super Admin : `[{ label, phone }]`, libellé dans la langue de la requête. **Aucun numéro n'est fourni par défaut** : si `helpLines` est vide, le message conseille d'appeler les urgences locales ou une personne de confiance.
- Limite : **3 demandes par fidèle et par 24 h** (fenêtre glissante, comptées en base, y compris les demandes supprimées) → `429`.
- Erreurs : 400 (validation), 401, 404 (église), 429.

### `GET /me/prayer-requests?cursor=&limit=`
Mes demandes, de la plus récente à la plus ancienne : `{ items, nextCursor }` (`limit` 1 à 50, 20 par défaut). Chaque élément :

```json
{ "id", "organization": { "id", "name", "slug" }, "need": { "slug", "label" } | null,
  "text", "visibility", "anonymous", "contactMe", "contactChannel",
  "status", "prayedCount", "lastPrayedAt", "answeredAt", "closedAt", "createdAt",
  "wallPost": { "id", "text", "anonymous", "status", "rejectionReason", "hidden", "prayCount" } | null }
```

Le fidèle ne voit jamais la note interne, l'éventuel responsable assigné ni les signalements de l'église.

### `GET /me/prayer-requests/:id`
Même forme qu'un élément ci-dessus.

### `POST /me/prayer-requests/:id/answered`
Passe la demande à `ANSWERED` (prière exaucée). Renvoie la demande.

### `POST /me/prayer-requests/:id/close`
Passe la demande à `CLOSED`. Renvoie la demande.

### `DELETE /me/prayer-requests/:id`
**Vraie suppression**, à tout moment : `{ deleted: true }`. La publication du mur liée est supprimée aussi.

### Statuts

`RECEIVED` → `PRAYED` (l'église touche « Nous avons prié », répétable, incrémente `prayedCount`) → `ANSWERED` (le fidèle) ; `CLOSED` (le fidèle ou l'église).

### Conservation

Une demande `PRAYED`, `ANSWERED` ou `CLOSED` est **supprimée automatiquement 6 mois après sa dernière activité** (`lastActivityAt` : changement de statut, « Nous avons prié », note…). Nettoyage au démarrage du serveur puis toutes les 24 h. Une demande `RECEIVED` n'expire pas.

## Église (back-office), droits selon les rôles ci-dessus

Toutes les routes : 403 sans droit, y compris pour le Super Admin.

| Route | Description |
|---|---|
| `GET /organizations/:orgId/prayer-requests?status=&need=&cursor=&limit=` | Liste (`status` : RECEIVED, PRAYED, ANSWERED, CLOSED ; `need` : slug ou `other`). Ne contient **que** les demandes que l'utilisateur peut lire. `{ items, nextCursor, counts: { RECEIVED, PRAYED, ANSWERED, CLOSED }, newCount }`. Chaque item : `id, status, visibility, need, isNew, displayName, contactMe, contactChannel, prayedCount, lastPrayedAt, reported, assignedTo, wallPost, createdAt, preview` (80 caractères, journalisé). `isNew` : jamais ouverte (à afficher en gras). |
| `GET /organizations/:orgId/prayer-requests/summary` | `{ new, weekReceived, weekPrayed }` : compteur du menu et ligne du tableau de bord (« X demandes cette semaine, Y portées en prière »). |
| `GET /prayer-requests/:id` | Détail (**lecture journalisée**) : item de liste + `text`, `phone` (**seulement si `contactMe`**, jamais en anonyme), `note`. `displayName` = prénom, ou « Un fidèle » / « A believer ». |
| `POST /prayer-requests/:id/prayed` | « Nous avons prié » : `status` → `PRAYED`, `prayedCount` +1, `lastPrayedAt`, **événement temps réel au fidèle**. Utilisable plusieurs fois ; 400 si la demande est `ANSWERED` ou `CLOSED`. Renvoie le détail. |
| `PATCH /prayer-requests/:id/note` | `{ note: string \| null }` (≤ 1 000 caractères, chiffrée, jamais montrée au fidèle). |
| `GET /organizations/:orgId/prayer-team` | ADMIN seulement : membres à qui confier : `{ items: [{ id, name, roles }] }`. |
| `PATCH /prayer-requests/:id/assign` | ADMIN seulement : `{ userId: uuid \| null }` (« Confier à… ») ; 400 si le membre ne peut pas lire cette demande. |
| `POST /prayer-requests/:id/report` | `{ reason? }` : signale une demande abusive (`reported: true`, compté dans les statistiques SA). |
| `POST /prayer-requests/:id/close` | `CLOSED`. |
| `GET /organizations/:orgId/prayer-wall?status=PENDING\|APPROVED\|REJECTED` | ADMIN : publications du mur de l'église (`{ items, nextCursor, counts }`). |
| `GET /organizations/:orgId/prayer-wall/pending-count` | `{ pending }`. |
| `PATCH /prayer-wall/:id/moderation` | ADMIN : `{ action: "approve" \| "reject", reason? }` (motif obligatoire pour refuser, montré à l'auteur). |

## Mur de prière

Une publication contient seulement la **version publique** (≤ 280 caractères, non chiffrée), sous le prénom de l'auteur ou « Anonyme » / « Anonymous ». Avec l'accord du fidèle (`shareOnWall`), elle est **publiée tout de suite** (`APPROVED`) si le pays a `wallAutoPublish` et que le texte passe les filtres (lien, e-mail, téléphone, mots interdits) ; sinon elle reste `PENDING` et l'église la valide (notification `wallPending` seulement dans ce cas). L'église peut toujours la refuser ensuite. Pas de commentaires.

Rattrapage des publications restées en attente avant cette règle : `npm run prayer:publish-pending` (aperçu) puis `npm run prayer:publish-pending -- --apply`. Le script publie aussi les témoignages publics en attente qui respectent la règle de publication automatique ; le reste attend l'église ou le Super Admin.

### `GET /prayer-wall?organizationId=&cursor=&limit=` — public
Du plus récent au plus ancien : `{ items, nextCursor }`. Item : `{ id, text, displayName, organization: { id, name, slug }, prayCount, prayedByMe, mine, createdAt }` (`prayedByMe` et `mine` seulement si un jeton valide est envoyé).

### `POST /prayer-wall/:id/pray` — connecté
« Je prie 🙏 » : une fois par fidèle (rejouer ne change rien). `{ prayed: true, prayCount }`. 400 sur sa propre publication. **Événement temps réel à l'auteur.**

### `POST /prayer-wall/:id/report` — connecté
`{ reason? }` → `{ reported: true }`. Un signalement par fidèle ; après **3 signalements distincts** la publication est masquée automatiquement et part dans la file de modération du Super Admin.

### `GET /prayer-wall/mine` — connecté
Mes publications, tous statuts : items du mur + `status` (`PENDING`, `APPROVED`, `REJECTED`), `rejectionReason`, `hidden`.

### `DELETE /prayer-wall/:id` — auteur
Retire (supprime) sa publication : `{ deleted: true }`.

## Super Admin

- `GET /admin/prayer/stats` : statistiques globales sans contenu : `{ requests: { total, byStatus, last7Days, last30Days, prayedTimes, reportedAsAbusive, contactRequested, churchesConcerned }, wall: { byStatus, hidden, prayers } }`.
- `GET /admin/prayer-wall?scope=hidden|all&page=&limit=` : file de modération du mur (texte public uniquement) : `{ items, total, page, limit, counts: { hidden } }`. Item : `{ id, text, displayName, organization, status, prayCount, hidden: { isHidden, byAdmin, reason, at }, reports: { count, notes } }`.
- `PATCH /admin/prayer-wall/:id/visibility` : `{ hidden: boolean, reason? }` (motif obligatoire pour masquer ; traite les signalements en attente).
- Numéros d'aide par pays : champ `helpLines` de `POST /admin/countries` et `PATCH /admin/countries/:id` : `[{ label, labelEn?, phone }]` (6 au plus ; `null` ou `[]` pour effacer). Il est aussi renvoyé par `GET /countries`.

## Événements temps réel (Socket.IO)

Namespace `/realtime`, chemin `/socket.io`, jeton d'accès dans `handshake.auth.token` (sans jeton, aucun événement personnel). Les événements sont envoyés dans la salle personnelle `user:<id>` de l'utilisateur concerné. **Le contenu d'une prière n'apparaît jamais** : seuls des identifiants et le nom de l'église sont transmis.

| Événement | Destinataires | Charge |
|---|---|---|
| `prayer.request.received` | membres de l'église autorisés à lire la demande (visibilité respectée) : « Nouvelle demande de prière » | `{ requestId, organizationId, organizationName }` |
| `prayer.request.prayed` | le fidèle auteur : « Votre église a prié pour vous » | `{ requestId, organizationId, organizationName }` |
| `prayer.wall.pending` | pasteur et administrateurs de l'église : une publication attend sa validation | `{ postId, organizationId, organizationName }` |
| `prayer.wall.prayed` | l'auteur d'une publication du mur : quelqu'un prie pour lui | `{ postId, prayCount }` |

Les événements sont éphémères : un client hors ligne les rattrape en relisant « Mes demandes » (`prayedCount`, `lastPrayedAt`) et les compteurs.

## Variable d'environnement

`PRAYER_ENCRYPTION_KEY` : 32 octets en base64 (`openssl rand -base64 32`) ou 64 caractères hexadécimaux. Obligatoire ; à sauvegarder et ne jamais changer (les demandes déjà chiffrées deviendraient illisibles).

## Mur : publications sans église

Voir `docs/intercesseurs.md` (section « Mur de prière pour les demandes aux intercesseurs ») : `organization` peut être `null`, `toIntercessors`, `intercessorsCount`, filtre `scope=intercessors`, validation par le Super Admin.

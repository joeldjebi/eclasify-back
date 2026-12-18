# Intercesseurs (API)

Contrat pour le site, l'app et la console. Préfixe `/api/v1`, jeton Bearer, `?lang=fr|en`. Erreurs habituelles `{ statusCode, errorCode, message }`.

## Modèle

- **Profil** (`IntercessorProfile`) : un par fidèle. `displayName` (2-80), `bio` (≤ 500), `photoUrl` https facultatif, église de rattachement facultative (déclarative), pays (celui du fidèle), `status` PENDING | VERIFIED | REJECTED | SUSPENDED, `verificationNote`, `verifiedAt`, `suspendedAt`, `profileUpdatedAt`. Seul le Super Admin valide.
- **Demande** : `organizationId` est facultatif. Le fidèle choisit église seule, intercesseurs seuls, ou les deux (`toIntercessors` + `intercessorConsent: true`). Une demande a toujours au moins un destinataire.
- **Engagement** (`IntercessorCommitment`) : un intercesseur sur une demande (unique). `mode` ONCE | DAILY, `days` 1-40 (ONCE = 1), `times` 1 à 3 heures « HH:mm » **heure locale du pays de l'intercesseur**, `note` ≤ 280 visible du fidèle, `startsAt`, `endsAt` (minuit local suivant le dernier jour), `status` ACTIVE | COMPLETED | WITHDRAWN.
- **Pointage** : « J'ai prié », un par créneau (jour local + heure) et par engagement.
- **Rappel** : un push à chaque créneau dû (tâche toutes les 5 min, clé unique engagement/jour/heure : jamais deux fois ; un jour déjà pointé n'est pas rappelé).
- **Signalement** : un par fidèle et par intercesseur, visible du Super Admin.

## Règles

- Les intercesseurs VALIDÉS lisent le **texte complet** (déchiffré côté serveur) des demandes `toIntercessors` ouvertes (RECEIVED ou PRAYED), après consentement du fidèle. Jamais de téléphone, de canal de contact, de note interne ni d'assignation. Anonyme : « Un fidèle » / « A believer ». Chaque lecture de détail est auditée (`intercession.read`).
- Une demande sans église ne peut ni aller sur le mur, ni demander un recontact (400). Elle est invisible de la boîte « Prières » des églises.
- Le quota 3 demandes / 24 h et la conservation 6 mois s'appliquent pareil.
- **Limites par pays** (Super Admin, `PATCH /admin/countries/:id`, entiers 1-100) : `intercessorsPerRequestMax` (défaut 10, engagements ACTIVE par demande, pays de la demande) et `requestsPerIntercessorMax` (défaut 15, ACTIVE par intercesseur, pays de l'intercesseur). Appliquées en transaction avec verrous : 409 au dépassement.
- **Compteur** : `prayedCount` = nombre total d'intercesseurs engagés, +1 à chaque engagement, plafonné par `intercessorsPerRequestMax` ; -1 si l'intercesseur se retire volontairement (la suspension ne décompte pas). Premier engagement : RECEIVED → PRAYED. Côté fidèle et intercesseur : `committedCount` / `maxIntercessors`.
- **Fin d'un engagement** : `endReason` = ANSWERED | CLOSED | REQUEST_DELETED | EXPIRED | WITHDRAWN | SUSPENDED. `intercessor_commitments.request_id` devient NULL si la demande est supprimée ou purgée : l'historique de l'intercesseur est conservé (`request: null`, `requestRemoved: true`, « Sujet retiré par le fidèle »).
- **Suppression d'un sujet porté** : `GET /me/prayer-requests/:id` renvoie `activeCommitments` et `deletePenaltyDays`. `DELETE /me/prayer-requests/:id` avec des engagements actifs répond 409 (`errorCode: INTERCESSORS_ACTIVE`, `activeCommitments`, `penaltyDays`) tant que `?confirm=true` n'est pas fourni ; confirmé : les intercesseurs reçoivent un push, et le fidèle ne peut plus créer de demande pendant `Country.prayerDeleteCooldownDays` jours (défaut 7, 0 = désactivé, 0-90) : `POST /me/prayer-requests` → 403 `errorCode: PRAYER_BLOCKED` + `blockedUntil`. `GET /me/prayer-requests/eligibility` → `{ blockedUntil, remainingToday }` ; `GET /me/prayer-requests` renvoie aussi `blockedUntil`. Clore, exaucer, ou supprimer sans engagement actif ne sanctionne pas. Super Admin : `GET /admin/prayer/penalties`, `requests.activePenalties` dans les stats.
- **Pointage par créneau** : `POST /intercession/commitments/:id/check-in` `{ time? }` (HH:mm). Sans `time` : le créneau du jour le plus récent déjà commencé, sinon le premier. 409 si déjà pointé ; 400 si l'heure n'est pas un créneau, si l'engagement n'est pas ACTIVE ou si aujourd'hui est hors période.
- **Assiduité** `attendance = { plannedSlots, dueSlots, prayedSlots, missedSlots, rate|null, days:[{date, slots:[{time, state:PRAYED|MISSED|UPCOMING, checkedAt?}]}] }` (MISSED : non pointé 3 h après l'heure). Présente dans `intercessors[]` côté fidèle (sans `days` dans la liste), dans l'`Engagement` côté intercesseur (+ `todaySlots`), et en global dans `stats.attendance` / `stats.attendanceRate` du profil et du détail admin.
- Demande exaucée ou close (par le fidèle ou l'église) : engagements ACTIVE → COMPLETED + push, plus aucun nouvel engagement. Purge à 6 mois : COMPLETED / EXPIRED, sans push.
- Suspension : profil inactif, engagements ACTIVE → WITHDRAWN. Le fidèle les voit encore dans `intercessors` avec `inactive: true`. Un retrait volontaire disparaît de la vue du fidèle. Réengagement possible après retrait ou fin.
- Modifier bio/photo : pas de nouvelle validation (un profil REJECTED qui se corrige repasse PENDING).

## Fidèle

| Route | Rôle |
|---|---|
| `POST /me/intercessor` | postuler `{ displayName, bio, photoUrl?, organizationId? }` → profil PENDING |
| `GET /me/intercessor` | mon profil (404 si absent) |
| `PATCH /me/intercessor` | `{ bio?, photoUrl? }` (null retire la photo) |
| `POST /me/prayer-requests` | + `organizationId?`, `toIntercessors?`, `intercessorConsent?` |
| `GET /me/prayer-requests`, `/:id` | + `toIntercessors`, `intercessors[]` |
| `POST /intercessors/:id/report` | `{ reason }` (≤ 500) → 201 `{ reported: true }` ; 409 si déjà signalé |

## Intercesseur validé (403 sinon)

`GET /intercession/requests?need=&cursor=&limit=` · `GET /intercession/requests/:id` · `POST /intercession/requests/:id/commit` `{ mode, days?, times[], note? }` · `GET /intercession/commitments` · `PATCH /intercession/commitments/:id` (mode, days, times, note) · `DELETE /intercession/commitments/:id` · `POST /intercession/commitments/:id/check-in` (409 si déjà fait aujourd'hui).

## Super Admin

`GET /admin/intercessors?status=&q=&country=&sort=createdAt|displayName|profileUpdatedAt&order=&page=&limit=` · `GET /admin/intercessors/:id` (profil, stats d'engagements, signalements) · `PATCH /admin/intercessors/:id/status` `{ status: VERIFIED|REJECTED|SUSPENDED, note }` (note obligatoire pour refus et suspension ; transitions : PENDING→VERIFIED/REJECTED, VERIFIED→SUSPENDED, SUSPENDED/REJECTED→VERIFIED, sinon 409). `GET /admin/prayer/stats` contient `intercessors`. Le Super Admin ne lit jamais le texte des demandes.

## Notifications push (routes `eclesify://app/…`)

Au fidèle : « X va prier pour votre sujet » (`prayer/requests/:id`). À l'intercesseur : rappel de créneau (`intercession/commitments/:id`), sujet exaucé ou clos (`intercession/commitments`), décision sur son profil (`intercession/profile`). `dataType: intercession`.

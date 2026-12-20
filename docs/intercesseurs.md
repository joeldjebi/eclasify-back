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

---

# Étape 2 : témoignages d'exaucement et page publique

## Témoignage d'exaucement (`PrayerTestimony`)

Un par demande, écrit par le fidèle sur une demande `ANSWERED`. `text` 10-1000, `anonymous`, `thanksNote` facultatif ≤ 280 (mot de remerciement aux intercesseurs), `publicConsent` (accepte la page publique des intercesseurs qui ont prié).

- Au moment d'exaucer : `POST /me/prayer-requests/:id/answered` accepte `{ testimony?: { text, anonymous, thanksNote?, publicConsent } }` (409 si un témoignage existe déjà, sans changer l'état). Plus tard : `POST /me/prayer-requests/:id/testimony` (même corps, 201 ; 409 si la demande n'est pas exaucée ou a déjà un témoignage), `PATCH` (champs partiels, 409 s'il est approuvé ; un témoignage refusé ou dont le consentement vient d'être accordé repasse `PENDING`), `DELETE` (à tout moment, même publié). Réponse : `{ id, text, anonymous, thanksNote, publicConsent, status: PENDING|APPROVED|REJECTED|null, rejectionReason, hidden, createdAt, updatedAt }` (`status` est `null` sans consentement).
- `GET /me/prayer-requests` et `/:id` : champ `testimony` (cette même forme, ou `null`).
- **Intercesseurs engagés** (tout engagement sauf retrait volontaire) : `Engagement.request.testimony = { text, anonymous, displayName, thanksNote, createdAt } | null`, visible toujours, même sans consentement public ou masqué. Push à la création : « <prénom ou Un fidèle> a témoigné : sa prière a été exaucée » (`eclesify://app/intercession/commitments/<id>`, jamais le texte). Pas d'appel du push à la modification.
- **Publication** : seulement avec `publicConsent`, après modération `PENDING → APPROVED | REJECTED` (motif obligatoire au refus, montré au fidèle). Sans consentement : jamais public, jamais modéré. Le témoignage n'entraîne aucune sanction.
- **Ville** : `city` facultatif (≤ 60, `null` ou vide l'efface) à la création comme en `PATCH`, passé aux mêmes filtres de publication automatique que le texte ; renvoyé au fidèle, aux intercesseurs engagés, sur la page publique, à l'accueil et au Super Admin (affiché « Nom · Ville »).
- **Note vocale ou vidéo** (même parcours que les témoignages de prédication) : le fichier part d'abord par `POST /testimonies/media` (`format` VOICE ≤ 2 min / VIDEO ≤ 90 s), puis le témoignage porte `format: VOICE|VIDEO`, `mediaId`, `consentMedia: true` ; jamais anonyme (400), `text` alors facultatif (réponse `text: ""`). En `PATCH` : un nouveau `mediaId` remplace l'ancien fichier (supprimé) ; `format: TEXT` exige un `text` et supprime le fichier. Toutes les vues (fidèle, intercesseurs engagés, page publique, accueil, Super Admin) ajoutent `format` et `media: { id, format, status, durationSec, url } | null` (`url` temporaire, null tant que le fichier est en préparation). Une voix ou une vidéo suit la même règle de publication qu'un texte : publiée tout de suite si la publication automatique du pays est active (et que le texte éventuel passe les filtres), sinon en attente du Super Admin, qui peut toujours l'écouter, la masquer ou la refuser ensuite ; les listes publiques ne la montrent qu'une fois le fichier prêt. Le fichier est supprimé avec le témoignage, avec la demande, et à la purge.
- **Rattachement** : table `prayer_testimony_intercessors` remplie à la création avec les intercesseurs engagés non retirés volontairement. La page publique d'un intercesseur lit cette table.
- **Conservation** : la suppression de la demande par le fidèle (ou de son compte) supprime le témoignage. À la purge à 6 mois, `request_id` passe à NULL : le témoignage **approuvé** reste publié ; les témoignages orphelins privés, en attente ou refusés sont supprimés.
- **Signalement public** : `POST /prayer-testimonies/:id/report` `{ reason? }` (fidèle connecté, 200 `{ reported: true }`, un par fidèle, 400 pour le sien, 404 si non publié ou masqué). 3 signalements en attente : masquage automatique (audité).

## Super Admin

- `GET /admin/prayer-testimonies?status=PENDING|APPROVED|REJECTED&hidden=true|false&sort=createdAt|submittedAt|moderatedAt&order=&page=&limit=` → `{ items, total, page, limit }`, seulement les témoignages consentis. Item : `{ id, text, anonymous, displayName, status, rejectionReason, hidden, hiddenByAdmin, hiddenReason, hiddenAt, moderatedAt, submittedAt, createdAt, intercessorsCount, pendingReports }`. `text` est le texte du témoignage (public par destination) ; le texte de la demande n'est jamais exposé.
- `PATCH /admin/prayer-testimonies/:id/moderation` `{ status: APPROVED|REJECTED, reason? }` (409 si déjà modéré).
- `PATCH /admin/prayer-testimonies/:id/visibility` `{ hidden: boolean, reason? }` (motif obligatoire pour masquer, seulement après approbation ; rétablir résout les signalements).
- Toutes les décisions sont auditées (`prayer_testimony.*`). `GET /admin/prayer/stats` contient `prayerTestimonies: { byStatus: {PENDING,APPROVED,REJECTED}, total, privateOnly, hidden, reports }`.

## Pages publiques (sans connexion, `?lang=fr|en`)

- `GET /intercessors/:id` : profil `VERIFIED` seulement (sinon 404).
  `{ id, displayName, photoUrl, bio, organization: {id,name,slug}|null, country: {iso2,name}, since, stats: { requestsCarried, answered, attendanceRate|null }, testimonies: { items: [{ id, text, displayName, createdAt }], nextCursor } }`.
  `requestsCarried` = engagements non retirés volontairement ; `answered` = ceux dont la demande est exaucée (ou terminés par un exaucement, y compris après purge). `displayName` du témoignage : prénom, ou « Un fidèle » / « A believer ». Aucune donnée de demande.
- `GET /intercessors/:id/testimonies?cursor=&limit=` (1-50, défaut 10) : `{ items, nextCursor }`, uniquement approuvés, consentis, non masqués.
- `GET /prayer-testimonies?page=&limit=` (public, 1-100, défaut 20) : « Voir tout » des prières exaucées de l'accueil, `{ items, total, page, limit }`, tous intercesseurs confondus, même item que `GET /intercessors/highlights` (`id, text, format, media, displayName, city, createdAt, intercessorsCount`).
- `GET /intercessors?q=&country=ISO2&sort=answered|recent&page=&limit=` : annuaire des profils `VERIFIED`, `{ items: [{ id, displayName, photoUrl, bio, organization, country, since, stats }], total, page, limit }` (tri `answered` par défaut, puis les plus récents).

---

# Étape 3 : offrandes directes, vérification d'identité, retraits

Un fidèle dont la prière a été exaucée (et témoignée) peut remercier directement un intercesseur qui a prié. L'argent est crédité au portefeuille de l'intercesseur ; celui-ci le retire en Mobile Money après vérification de son identité, les versements étant validés **à la main** par le Super Admin. Aucun transfert sortant automatique, aucun appel de transfert FineoPay.

## Règles

- **Éligibilité** : demande `ANSWERED` **et** témoignage d'exaucement existant (quel que soit son statut de publication) ; intercesseur engagé sur cette demande (engagement non retiré volontairement) dont le profil est `VERIFIED` (un suspendu ne reçoit plus d'offrande). Un fidèle ne peut offrir que sur SA demande (404 sinon) ; refus d'éligibilité : 403 avec le motif. Plusieurs offrandes, à plusieurs intercesseurs, sont possibles ; une offrande = un paiement = un intercesseur.
- **Frais de service** : taux « offrande » du pays (`Country.offeringServiceFeeRate`, 5 % par défaut ; `cardOfferingServiceFeeRate` pour le canal carte avec FineoPay PSP), toujours payés par le **fidèle** (l'intercesseur reçoit le montant choisi en entier). Arrondi au franc supérieur, calculé sur le montant (comme les semences). Le réglage « frais FineoPay payés par » (`providerFeesPaidBy`) s'applique comme pour les semences : en mode `PAYER`, aucun frais de service Eclesify (total = montant) ; en mode `PLATFORM`, frais = taux × montant, crédités à la plateforme.
- **Montants** : entiers ; minimum et maximum = ceux des semences du pays (`minAmount`, `maxAmount`). Message facultatif ≤ 280 ; option `anonymous` (l'intercesseur voit « Un fidèle »).
- **Paiement** : agrégateur actif du pays (registre existant, canal obligatoire avec FINEOPAY_PSP), page de retour `/offrande/retour/<paymentId>` (`?from=app` pour l'app), expiration comme les autres paiements. Au succès (callback ou webhook, idempotent) : écriture `PAYMENT_RECEIVED` + `amount` sur le portefeuille `INTERCESSOR` (créé au premier paiement, `Wallet.intercessorId` unique), frais de service `PLATFORM_COMMISSION` sur le portefeuille plateforme. Push à l'intercesseur : « Vous avez reçu une offrande de 1 000 FCFA de <prénom ou Un fidèle> » (`eclesify://app/intercession/wallet`). Pas de reçu e-mail pour une offrande.
- **Vérification d'identité (KYC)** exigée avant le premier retrait : nom et prénoms, numéro de pièce (chiffré AES-256-GCM au repos, contexte lié au profil ; visible en clair du seul Super Admin), type de pièce facultatif, selfie (photo téléversée, réencodée en JPEG sans EXIF, `MediaFile` IMAGE non public, jamais d'URL publique : le Super Admin y accède par lien signé de 2 minutes ; chaque lecture du détail est auditée `intercessor_kyc.read`). Statuts `PENDING` → `VERIFIED` | `REJECTED` (motif obligatoire) ; re-soumission possible après un refus ; une identité `VERIFIED` ne se resoumet pas (409) mais le Super Admin peut la révoquer (`VERIFIED` → `REJECTED`). Soumission réservée aux profils `VERIFIED`.
- **Retraits** : profil `VERIFIED` (non suspendu) + KYC `VERIFIED` ; Mobile Money (numéro E.164 + opérateur ; `holderName` = nom vérifié, que le Super Admin compare au titulaire du compte) ; frais de retrait et minimum de retrait du pays (comme les ministères) ; une seule demande active ; montant réservé (écriture `WITHDRAWAL`) dans une transaction sérialisable ; l'intercesseur peut annuler tant que `REQUESTED` ; refus / échec / annulation : une seule contre-passation `WITHDRAWAL_REVERSAL` (transition conditionnelle) ; payé : frais de retrait collectés par la plateforme. Réutilise `Withdrawal` et `transitionWithdrawal`.
- **Suspension** : plus d'offrande ni de retrait ; le solde reste visible et conservé.
- **Suppression de compte** : refusée (409 `INTERCESSOR_BALANCE`) tant que le portefeuille a un solde ou un retrait en cours ; le KYC (numéro, selfie) est toujours effacé ; un profil qui a reçu des offrandes est conservé pour le registre mais anonymisé et suspendu.

## Fidèle

| Route | Rôle |
|---|---|
| `GET /me/prayer-requests/:id/offering-quote?intercessorId=&amount=&channel=` | `{ intercessorId, provider, channel, channels[{code,name,type}], price, serviceFee, serviceFeeRate, total, net, feeBearer:'PAYER', providerFeesPaidByPayer, minAmount, maxAmount, currency, currencySymbol, currencyDecimals }` |
| `POST /me/prayer-requests/:id/offerings` | `{ intercessorId, amount, message?, anonymous?, channel?, client?: 'web'\|'app' }` → 201 offrande (ci-dessous) avec `paymentUrl` (ou `validationData` en PSP) |
| `GET /me/offerings?cursor=&limit=` | `{ items: Offrande[], nextCursor }` (paiements abandonnés exclus) |
| `GET /me/offerings/:id` | une offrande (page de retour) ; 404 si ce n'est pas la mienne |
| `GET /me/prayer-requests/:id` (et liste, `answered`, `close`) | chaque `intercessors[]` gagne `canOffer` (bool) et `offeredTotal` (offrandes réussies de cette demande à cet intercesseur) |

Offrande : `{ id, reference, status: INITIATED|PENDING|SUCCEEDED|FAILED|EXPIRED|REFUNDED, amount, serviceFee, serviceFeeRate, total, feeBearer, providerFeesPaidByPayer, currencyCode, currencySymbol, message, anonymous, createdAt, paidAt, expiresAt, receiptNumber, paymentUrl, provider, channel, validationData, intercessor: { id, displayName, photoUrl }, prayerRequestId }`.

## Intercesseur (profil existant ; 404 sans profil)

| Route | Rôle |
|---|---|
| `GET /me/intercessor` | + `kycStatus` (null | PENDING | VERIFIED | REJECTED), `kycNote` (motif si refusé), `wallet: { currency, currencySymbol, balance, available, pending, totalReceived }` |
| `GET /me/intercessor/wallet?cursor=&limit=` | `{ currency, currencySymbol, currencyDecimals, balance, available, pending, totalReceived, minWithdrawalAmount, withdrawalFeeRate, kycStatus, kycNote, canWithdraw, withdrawBlock, hasActiveWithdrawal, offerings: { items: [{ id, amount, date, from, message, subject: { requestId, need, removed } }], nextCursor }, withdrawals: [{ id, status, amount, feeRate, feeAmount, netAmount, operator, destination (masquée), reason, createdAt, paidAt }] }` ; `from` = prénom ou « Un fidèle » ; `balance` = fonds détenus (retraits en cours compris), `available` = retirable, `pending` = retraits en cours |
| `GET /me/intercessor/kyc` | `{ status: null }` ou `{ status, fullName, idType, idNumber (masqué), hasSelfie, note, submittedAt, reviewedAt }` (jamais le selfie) |
| `POST /me/intercessor/kyc` | multipart : `fullName` (3-120), `idType?` (≤ 40), `idNumber` (4-60), fichier `selfie` (JPEG/PNG/WebP ≤ 5 Mo, type et signature contrôlés) → même forme que le GET ; 403 profil non validé, 409 déjà vérifié |
| `GET /me/intercessor/withdrawals/quote?amount=` | `{ currency, currencySymbol, amount, feeRate, fee, net, available, minWithdrawalAmount, withdrawBlock }` |
| `POST /me/intercessor/withdrawals` | `{ amount, phone (+E.164), operator }` → 201 `{ id, status, amount, feeRate, feeAmount, netAmount, operator, destination, reason, createdAt, paidAt }` ; 403 (`withdrawBlock` : NOT_VERIFIED, KYC_REQUIRED, KYC_PENDING, KYC_REJECTED), 400 (minimum, solde, numéro), 409 (demande déjà en cours) |
| `DELETE /me/intercessor/withdrawals/:id` | annule si `REQUESTED` (409 sinon ; 404 si ce n'est pas la mienne) |

Push : décision KYC, retrait approuvé / versé / refusé / en échec (route `eclesify://app/intercession/wallet`).

## Super Admin

- `GET /admin/intercessor-kyc?status=&q=&page=&limit=` → `{ items: [{ id, status, fullName, idType, submittedAt, reviewedAt, intercessor: { id, displayName, status, country }, user }], total, page, limit }` (en attente d'abord, les plus anciennes en premier ; jamais le numéro ni le selfie).
- `GET /admin/intercessor-kyc/:id` → + `idNumber` (en clair), `selfieUrl` (lien signé 2 min), `note`, `reviewedBy` ; lecture auditée.
- `PATCH /admin/intercessor-kyc/:id` `{ status: VERIFIED|REJECTED, note? }` (note obligatoire au refus ; PENDING → VERIFIED/REJECTED, VERIFIED → REJECTED, sinon 409) → `{ id, status, note, reviewedAt }`.
- `GET /admin/intercessors/:id` gagne `kycStatus`, `kycId`, `wallet` (résumé).
- **Retraits** : même page `GET /admin/withdrawals` (+ filtre `owner=BRANCH|INTERCESSOR`, recherche par nom affiché ou nom vérifié) ; chaque élément gagne `ownerType`, `beneficiary` (« Intercesseur <nom> » ou le ministère), `intercessor: { id, displayName, status, country, kycStatus, kyc: { id, status, fullName } } | null` ; `organization` et `branch` sont `null` pour un intercesseur. Mêmes actions `approve` / `reject` / `pay` / `fail` (push à l'intercesseur).
- **Pays** : `PATCH /admin/countries/:id` accepte `offeringServiceFeeRate` et `cardOfferingServiceFeeRate` (0-50, 2 décimales), exposés aussi par la liste publique des pays.
- **Finances** : `GET /admin/transactions` accepte `type=INTERCESSOR_OFFERING` ; pour une offrande `organization` et `branch` valent `null`, `beneficiary: { kind: 'INTERCESSOR'|'ORGANIZATION', id, name }`, `intercessor: { id, displayName }`, `target.kind = 'INTERCESSOR'` ; le détail liste les écritures (portefeuille `ownerType: INTERCESSOR` + `intercessor`). `GET /admin/finance/report` : `inflows.byType.INTERCESSOR_OFFERING`, `split.intercessors` (part nette des offrandes, distincte de `split.ministries`), `balances.intercessors { total, available, reserved }`, `months[].offering`, `intercessors`, `intercessorsBalance` ; l'écart de contrôle inclut les portefeuilles des intercesseurs.

## Modèle de données

`PaymentType.INTERCESSOR_OFFERING` ; `Payment.branchId` facultatif + `intercessorId`, `prayerRequestId` (SetNull), `anonymous` ; contrainte SQL `payments_beneficiary_check` (offrande ⇒ intercesseur et pas de branche ; autres types ⇒ branche et pas d'intercesseur) ; `WalletOwnerType.INTERCESSOR`, `Wallet.intercessorId` unique + contrainte `wallets_owner_check` ; table `intercessor_kyc` ; colonnes pays `offering_service_fee_rate`, `card_offering_service_fee_rate`. Migration `20270102100000_intercessor_offerings`.

## Programme, historique et notification par prière (fidèle)

- Chaque élément de `intercessors[]` (détail et liste) a `nextSlotAt` : prochain créneau à venir en ISO UTC (selon `mode`/`days`/`times`, la période `startsAt`/`endsAt` et le fuseau `timezone` de l'intercesseur), `null` si l'engagement est terminé, le sujet exaucé ou clos, ou s'il ne reste aucun créneau. La demande a `notifyOnPrayer` (défaut `true`).
- `GET /me/prayer-requests/:id/prayer-log?before=<ISO>&limit=20` (1-50) : `{ items:[{ id, type:"COMMITTED"|"PRAYED"|"ENDED", at, intercessor:{ id, displayName, photoUrl }, slot:{ localDate, time }|null, endReason|null }], nextBefore }`, du plus récent au plus ancien ; `nextBefore` à repasser en `before`. Auteur seulement (404 sinon). Jamais le texte de la demande.
- `PATCH /me/prayer-requests/:id/notifications` `{ notifyOnPrayer:boolean }` → la demande présentée (même forme que `GET /:id`).
- Push à l'auteur à chaque pointage (« On vient de prier pour vous » / « Someone just prayed for you », route `prayer/requests/:id`) si `notifyOnPrayer` et que la demande est RECEIVED ou PRAYED.

## Mur de prière pour les demandes aux intercesseurs (sans église)

- `POST /me/prayer-requests` : `shareOnWall` (+ `wallText`, `wallAnonymous`) est accepté avec `toIntercessors: true` sans `organizationId`. Le post (`organizationId = null`) est publié tout de suite si le pays a `wallAutoPublish` et que le texte passe les filtres ; sinon il reste PENDING et c'est le **Super Admin** qui le valide. Avec une église (même si `toIntercessors`), même règle de publication automatique, et l'église valide ce que les filtres ont retenu. Sans église ni intercesseurs : 400.
- `GET /prayer-wall` : publié = APPROVED, non masqué, et (église vérifiée OU sans église). Chaque post a en plus `organization: {id,name,slug}|null`, `toIntercessors: boolean`, `intercessorsCount: number|null` (engagements ACTIVE de la demande liée si `toIntercessors`, sinon null). Filtre `?scope=intercessors` : seulement les posts sans église ; `?organizationId=` ne les inclut jamais ; les deux ensemble : 400. Mêmes champs dans `GET /prayer-wall/mine` et dans `wallPost` des demandes du fidèle (qui ajoute `organization`).
- Super Admin : `GET /admin/prayer-wall/pending?cursor&limit` → `{ items:[{ id, text, anonymous, displayName, createdAt, intercessorsCount, countryName }], nextCursor, total }` (plus anciens d'abord, texte public seulement) ; `PATCH /admin/prayer-wall/:id/moderation` `{ action:"approve"|"reject", reason? }` → `{ id, status }` (404 si le post a une église ; audit `prayer_wall.admin.approve|reject` ; aucune notification, comme la modération par l'église). `GET /admin/prayer/stats` contient `wallPendingIntercessors`.
- L'église ne peut pas modérer un post sans église (404). « Je prie », signalements, masquage automatique (3 signalements) et masquage par le SA fonctionnent pareil ; supprimer la demande (ou la purge à 6 mois) supprime le post sans église.

# FineoPay : points à confirmer

## Documentation officielle (trouvée le 16/12/2026) : https://devsandbox.fineopay.com/

Spécification OpenAPI : https://devsandbox.fineopay.com/api-spec.yaml

- **Environnements** : bac à sable `https://dev.fineopay.com/api/v1/business/dev` ;
  **production `https://api.fineopay.com/api/v1/business/dev`** (malgré le « /dev »).
- **Authentification** : en-têtes `businessCode` et `apiKey` (vérifié : les autres formes sont refusées).
- **Création** `POST /checkout-link` : `title`, `amount` (entier XOF, min. 100), `callbackUrl`, `redirectUrl`,
  `autoRedirect`, `syncRef` (tous obligatoires), `inputs` facultatif. Les autres champs sont ignorés sans erreur.
  Réponse : `{ data: { checkoutLink, linkCode } }`.
- **Callback** (POST JSON sur `callbackUrl`, **sans jeton ni signature**) :
  `{ syncRef, title, paylinkCode, reference: "TRX…", clientAccount, amount, fees, status: "success"|"failed", data }`.
  `amount` = montant de base (hors frais).
- **Détail d'une transaction** `GET /transactions/{reference}` (TRX…) :
  `{ data: { transaction: { reference, amount, fees, direction: cashin|cashout, status: pending|success|failed,
  payLink: { title, redirectUrl } } } }`. Une référence inconnue renvoie HTTP 500.
- **Retour navigateur** : FineoPay ajoute `?reference=TRX…&syncRef=…&status=success|failed` à `redirectUrl`
  (à ne pas croire sans vérification côté serveur).
- **Lecture publique d'un lien** : `GET /api/v1/business/checkout/index?businessCode=…&linkCode=…` (sans clé)
  renvoie le lien, **y compris `callbackUrl`** : ne jamais mettre de secret dans l'URL de callback.

### Ce que fait l'API Eclesify
Le callback n'est qu'un signal. Un succès n'est retenu qu'après `GET /transactions/{reference}` avec notre clé :
statut `success`, sens `cashin`, même montant, `payLink.redirectUrl` contenant le chemin de retour du TYPE de paiement et son identifiant (`/semer/retour/<id>` pour une semence, `/boutique/retour/<id>` pour une commande boutique ; voir `src/payments/return-path.ts`, un type n'accepte jamais le chemin de l'autre)
(preuve que la transaction a été payée sur NOTRE lien), et transaction pas déjà rattachée à un autre paiement.

---

Historique (avant la documentation) :

**La documentation de FineoPay n'a pas pu être consultée.** Recherches faites : `fineopay.com`
(site Nuxt sans page de documentation ni mention d'API dans ses fichiers), `docs.fineopay.com` et
`developers.fineopay.com` (ne répondent pas), `api.fineopay.com` (renvoie 404 sur `/`), la recherche
web (aucun résultat). La documentation est probablement dans l'espace marchand (`app.fineopay.com`),
derrière une connexion. Aucun appel au vrai FineoPay n'a été fait pour deviner les formats.

Toute la dépendance au format de FineoPay est isolée dans `src/payments/fineopay.adapter.ts` (noms de
champs, en-têtes, statuts) et `src/payments/callback-token.ts` (présentation du jeton). Une fois la
documentation lue, seuls ces deux fichiers changent. Ce qui suit est la forme **supposée**.

| Sujet | Supposé dans le code | À confirmer |
|---|---|---|
| Création | `POST {FINEOPAY_BASE_URL}{FINEOPAY_CHECKOUT_PATH}` (JSON) | Méthode, chemin exact |
| Authentification | `Authorization: Bearer <clé>`, `X-API-Key: <clé>` et `X-Business-Code: <code>` ; `businessCode` aussi dans le corps | Nom de l'en-tête de clé ; le code business est-il en en-tête, dans le corps ou dans l'URL ? |
| Corps | `businessCode, amount, currency ("XOF"), reference, description, returnUrl, callbackUrl, customer{name, phone, email}` | Noms exacts (`returnUrl` / `successUrl` / `redirectUrl`…), montant en unité entière ou en centimes, champs du payeur, longueur de la description |
| Réponse | URL lue dans `checkoutUrl`, `checkoutLink`, `paymentUrl`, `url`, `link` (racine ou `data`), identifiant dans `transactionId`/`id` ; l'URL doit être en https | Noms réels ; durée de validité du lien |
| Callback : forme | JSON avec `reference` (ou `merchantReference`, `orderId`), `status`, `amount`, `currency`, `transactionId` (racine ou `data`) | Format réel ; nombre et délai des nouvelles tentatives ; réponse attendue (200 ?) |
| Callback : `FINEOPAY_CALLBACK_TOKEN` | Jeton partagé en en-tête `X-Callback-Token` / `X-Fineopay-Token` / `Authorization: Bearer`, à défaut `?token=` dans l'URL de callback ; comparaison à temps constant | Est-ce un jeton, ou une **signature HMAC** du corps (alors il faut le corps brut, à ajouter) ? En-tête exact ? FineoPay accepte-t-il une URL de callback avec paramètre ? |
| Statuts | Succès : `SUCCESS, SUCCEEDED, SUCCESSFUL, PAID, COMPLETED, APPROVED, CONFIRMED` ; échec : `FAILED, DECLINED, REJECTED, ERROR, CANCELLED, EXPIRED, ABANDONED` ; attente : `PENDING, PROCESSING, INITIATED` ; tout autre statut est ignoré | Liste réelle ; distinction annulé / échoué |
| Vérification | Facultative : si `FINEOPAY_STATUS_PATH` est défini (ex. `/transactions/{reference}`), chaque callback de succès est revérifié par `GET` avant validation ; absent = pas de revérification | Cette route existe-t-elle, avec quel chemin et quelle réponse ? **À renseigner dès que connue** : c'est la meilleure défense contre un callback forgé |
| Montant du callback | Vérifié s'il est présent ; un callback de succès sans montant est accepté (jeton valide) et journalisé `amountVerified:false` | Le callback contient-il toujours le montant ? Sinon, la route de vérification devient indispensable |
| IP de FineoPay | Aucun filtrage | Liste d'adresses à autoriser, si FineoPay en publie |
| Mode `/dev` | Même formats qu'en production | Comptes et moyens de paiement de test, montants de test, URL de production |
| Retour du navigateur | `returnUrl` = `https://eclesify.com/semer/retour/<id>` (`?from=app` pour l'app) | FineoPay ajoute-t-il des paramètres au retour ? Accepte-t-il une URL de retour unique pour succès et échec ? |

Ce qui est indépendant de FineoPay et déjà testé (faux serveur local, `test/fineopay-seeds.e2e-spec.ts`) :
référence unique, limites du pays, jeton obligatoire, idempotence, montant, jamais de retour en arrière,
expiration à 2 h, reçu, e-mail, registre (net pour l'église, commission pour la plateforme).

## Frais de service (lot 0)

Le montant envoyé à FineoPay est `totalAmount` (prix + frais de service si le fidèle les paie ; le prix sinon). La
notification et le détail de transaction contiennent `fees` : son SENS n'est pas confirmé (frais retenus sur le
marchand, ou ajoutés au payeur par FineoPay ?). Il est donc seulement mémorisé (`payments.provider_fee_reported`)
et jamais utilisé dans le registre. La part FineoPay du FA (FAF) est ESTIMÉE avec `countries.provider_fee_rate`
(`payments.provider_fee_estimate`). À confirmer : sens de `fees`, et si le montant crédité à Eclesify est
`amount − fees`. Une fois confirmé, on pourra écrire une écriture `PROVIDER_FEE` réelle et ne garder en
`PLATFORM_COMMISSION` que le reste (CE).

## FineoPay PSP (second agrégateur)

Source : https://psp-doc.fineopay.com/documentation. Code : `src/payments/providers/` (adaptateur pur :
`fineopay-psp.adapter.ts`). Tout est testé sur des réponses SIMULÉES conformes à la documentation (la sandbox
de test peut refuser la clé sur les routes protégées).

| Sujet | Supposé dans le code | À confirmer |
|---|---|---|
| Authentification | `X-API-Key`, `x-environment: sandbox\|live`, `Content-Type: application/json` | Clé de test refusée sur les routes protégées (`INVALID_API_KEY`) : à vérifier avec FineoPay |
| Création | `POST /payments/initiate`, workflow `in_app`, `successRedirectUrl`/`failedRedirectUrl` = nos pages de retour ; lien = `validationData[]` de méthode `link` (https) | Comportement réel d'`in_app` selon le canal (lien, USSD, push) ; données `validationData` des autres méthodes |
| Statut | `GET /payments/{transactionId}/status` : lu à la racine, dans `data`, `data.transaction` ou `payment` (`status`, `amount`, `currency`, `merchantReference`, `transactionId`) ; sans montant, un succès n'est pas confirmé | **La forme de cette réponse n'est pas documentée** |
| Webhook : signature | HMAC-SHA256 hex de `JSON.stringify(payload)` ; on accepte le payload SANS le champ `signature` (variante probable), puis AVEC ; préfixe `sha256=` facultatif ; en-têtes `x-signature`/`x-fineopay-signature` acceptés aussi | Le payload signé inclut-il `signature` ? Octets bruts ou JSON re-sérialisé (l'ordre des clés doit alors être celui de FineoPay) ? |
| Webhook : secret | `FINEOPAY_PSP_WEBHOOK_SECRET` | **Non documenté** : d'où vient-il (clé API ? secret retourné par `POST /webhooks` ?) |
| Événements | `payment.completed` → succès ; `payment.failed`/`payment.cancelled` → échec ; `payment.initiated` ignoré. Toujours revérifié par le statut | Nouvelles tentatives, délai, expiration (`payment.expired` ?) |
| Canaux | `GET /channels` (public) : actifs de type `mobile_money` ou carte (`card`, `visa`, `mastercard`), cache 5 min, repli sur orange_money/mtn_momo/moov_money/wave | Valeur exacte du type « carte » ; canaux par pays |
| Frais | Aucun champ documenté : on garde l'estimation (`providerFeeRate`) et on enregistre `fees`/`fee` s'il apparaît | Frais par canal, sens |
| Solde | `GET /balances` → `data[{ currency, available, ledger }]`, lecture seule | Notre total (portefeuilles BRANCH + PLATFORM + retraits en cours) inclut aussi les paiements FineoPay Lien : l'écart n'a de sens que si tous les pays sont en PSP |
| Webhook (enregistrement) | `POST /webhooks` : `name, webhookUrl, eventTypes[4 payment.*], transactionTypes ["payment"], isActive, maxRetries 5, timeoutSeconds 30` | Valeur attendue de `transactionTypes` |
| Transferts | **Jamais appelés** : le client refuse tout chemin hors liste blanche (`/transfers`, `/payout`…) | — |

## Offrandes aux intercesseurs (bénéficiaires personnes physiques)

Les offrandes passent par les mêmes agrégateurs (FineoPay Lien ou PSP), avec la même vérification de statut,
d'idempotence et de page de retour (`/offrande/retour/<paymentId>`). L'argent est encaissé sur le compte marchand
d'Eclesify (les offrandes ne sont PAS versées automatiquement à l'intercesseur) : il est ensuite crédité dans le
registre (portefeuille `INTERCESSOR`) et retiré à la main (Mobile Money, validation du Super Admin). À confirmer
avec FineoPay :

| Sujet | Supposé dans le code | À confirmer |
|---|---|---|
| Encaissement pour le compte de tiers | Eclesify encaisse puis reverse manuellement à une personne physique | Le contrat FineoPay autorise-t-il un marchand à collecter des fonds reversés à des particuliers (agrément, statut d'agent, plafonds) ? |
| Titulaire du compte de retrait | Le nom vérifié (KYC) est affiché au Super Admin, qui le compare au nom du compte Mobile Money avant de verser | Existe-t-il un contrôle du titulaire (lookup de nom) côté FineoPay avant un transfert ? |
| Transferts sortants | **Jamais appelés** (aucune automatisation, aucun appel `/transfers`) | Si un jour automatisés : API de transfert vers un numéro Mobile Money, frais, délais |
| Frais | Identiques aux autres paiements (`fees` seulement mémorisé) | Voir « Frais de service » |

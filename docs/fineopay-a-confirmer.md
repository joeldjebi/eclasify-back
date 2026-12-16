# FineoPay : points à confirmer

## Vérifié sur l'API réelle le 16/12/2026

- **Authentification** : en-têtes `businessCode` et `apiKey` (sans « x- »). `Authorization: Bearer`, `X-API-Key`
  et `X-Business-Code` sont refusés (« Identifiants requis mais non fourni »).
- **Création** : `POST {FINEOPAY_BASE_URL}/checkout-link`. Champs enregistrés : `title` (obligatoire),
  `description`, `amount`, `syncRef` (notre référence), `redirectUrl`, `autoRedirect`, `callbackUrl`.
  Les autres champs (`reference`, `returnUrl`, `currency`, `customer`…) sont **ignorés sans erreur**.
- **Réponse** : `{ success, message, data: { checkoutLink, linkCode } }`.
- **Lecture publique d'un lien** : `GET /api/v1/business/checkout/index?businessCode=…&linkCode=…` (sans clé)
  renvoie le lien, **y compris `callbackUrl`** : ne jamais mettre de secret dans l'URL de callback.
- **Transactions** : `GET {FINEOPAY_BASE_URL}/transactions` liste les transactions du compte
  (`reference` TRX…, `amount`, `status` success/failed/pending, `payLink`…). Le préfixe `/dev` renvoie
  l'historique réel du compte : ce n'est probablement **pas** un bac à sable.
- **Encore inconnu** : format et authentification du **callback** (jeton ? signature ?), route de
  vérification d'une transaction précise.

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

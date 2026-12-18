# Boutique (lot 1)

Biens physiques vendus par les ministères, payés en Mobile Money (FineoPay), retirés à l'église avec un code.

- Stock par branche (`product_stocks`) : `quantity` = disponible, `reserved` = en commandes non payées.
- Commande : transaction sérialisable, réservation de 30 minutes (`orders.reserved_until`), paiement `PURCHASE`
  (frais de service figés comme pour les semences), retour FineoPay `/boutique/retour/<id du paiement>`.
- Succès du paiement (callback) : commande `PAID`, code de retrait posé, `reserved` libéré, écritures du registre sur
  le portefeuille de la branche de retrait. Échec : `CANCELLED`. Expiration (tâche de `PaymentExpiryService`, toutes
  les 10 min) : `EXPIRED`. Dans tous les cas le stock est rendu UNE fois (transition conditionnelle sur le statut).
- Paiement confirmé APRÈS l'expiration de la réservation : la commande repasse `PAID` ; le stock est repris s'il
  reste, sinon la commande reste payée et `shop.order.oversold` est journalisé (à traiter par le ministère / le SA).
- Retrait : `PAID` → `READY` (prête) → `PICKED_UP` par code ou jeton signé (HMAC-SHA256 avec `JWT_ACCESS_SECRET`).
- **Annulation par le ministère d'une commande payée (`PAID`/`READY`) : NON en V1.** Elle sera traitée avec les
  remboursements par le Super Admin.
- Notifications : message ciblé via `PushNotifyService` (campagne `TRANSACTIONAL`, masquée de la liste du Super Admin).
- Agrégateur de paiement : la commande passe par l'agrégateur actif du pays (`FINEOPAY_LINK` par défaut, ou `FINEOPAY_PSP`).
  Avec la PSP, `channel` est obligatoire dans `POST /shop/orders` (le devis `GET /shop/quote?channel=…` renvoie `provider`,
  `channels` et les frais du type de canal) ; l'échec ou l'annulation du paiement libère le stock comme avant.

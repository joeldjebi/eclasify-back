# Connexion par code e-mail et ajout de l'e-mail (back-office, site futur, app mobile plus tard)

L'OTP SMS (`/auth/otp/request`, `/auth/otp/verify`) est inchangé : l'app mobile continue de s'en servir.

## Connexion et inscription (public)
- `POST /auth/email-code/request { email }` : code à 6 chiffres par e-mail, valable 10 min, 5 essais.
  Réponse identique que l'adresse soit connue ou non : `{ message, retryAfterSec, codeLength }`.
  Limites : 20/heure par IP ; par adresse 1 par minute et 5 par heure (429 + `retryAfterSec`).
  Chaque demande remplace le code précédent. Seul le hash (HMAC) est stocké (`email_codes`).
- `POST /auth/email-code/verify { email, code }` : `{ accessToken, refreshToken, isNew, profileComplete }`.
  Adresse inconnue : compte créé avec `emailVerifiedAt = now`. Demander prénom et nom (`PATCH /auth/me`)
  si `profileComplete` est faux. 400 avec `code` : `CODE_EXPIRED`, `CODE_INVALID`, `CODE_EXHAUSTED`.

## Ajouter ou changer son e-mail (connecté, utilisable par l'app mobile)
- `POST /auth/me/email/request { email }` : envoie un code à la nouvelle adresse (`{ email, retryAfterSec, codeLength }`).
  409 « Cette adresse e-mail est déjà utilisée par un autre compte. »
- `POST /auth/me/email/verify { code }` : enregistre l'adresse vérifiée (`{ email, emailVerified: true }`).
  Mêmes erreurs 400 que ci-dessus. Ensuite, le compte peut se connecter par code e-mail.

## Numéro de connexion et numéro de contact
- `users.phone` : identifiant de connexion de l'app, toujours vérifié par SMS. Jamais écrit depuis le back-office.
- `users.contactPhone` : numéro de contact facultatif, NON vérifié, non unique. `PATCH /auth/me
  { contactPhone, contactCountry? }` (`null` ou `""` pour l'effacer). Exposé par `GET /auth/me`.
  Utilisé pour « Recontactez-moi » (prière) quand il n'y a pas de `phone`.

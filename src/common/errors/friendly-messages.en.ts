/**
 * Messages en anglais (langue de la requête `en`).
 *
 * Les clés sont les messages français tels qu'ils sont montrés (après adoucissement par
 * friendlyMessage) : un message métier est écrit une seule fois, en français, dans les
 * services, et traduit ici. Un message absent de ce catalogue est remplacé, en anglais,
 * par le message par défaut de son statut HTTP (jamais de français dans une réponse `en`).
 */

/** Messages par défaut, selon le statut HTTP. */
export const DEFAULT_MESSAGES_EN: Record<number, string> = {
  400: 'Some details need checking. Please correct them and try again.',
  401: 'To continue, please sign in again. It only takes a moment.',
  403: 'This area isn’t open to you yet. Reach out to your leader if needed.',
  404: 'This content is no longer available. Discover other messages.',
  405: 'This action isn’t available here. Refresh the page and try again.',
  409: 'This already exists. Try another name or refresh the page.',
  413: 'This file is a little heavy. Try a lighter version.',
  415: 'This format isn’t supported. Try another file.',
  422: 'Some details need checking. Please correct them and try again.',
  429: 'Easy there 🙂 Wait a few seconds before trying again.',
  500: 'Something went wrong on our side. Please try again in a moment.',
  503: 'Eclesify is taking a short break. Please try again in a moment.',
};

/** Message français montré → message anglais. */
export const EN_MESSAGES: Record<string, string> = {
  // ── Semences et paiements ──
  'Choisissez un moyen de paiement.': 'Choose a payment method.',
  'Le paiement en ligne n’est pas encore disponible dans ce pays.':
    'Online payment is not available in this country yet.',
  'Ce moyen de paiement n’est pas disponible pour le moment. Choisissez-en un autre.':
    'This payment method is not available right now. Please choose another one.',
  'FineoPay PSP n’est pas configuré sur le serveur (clé API ou adresse manquante). Configurez-le avant de l’activer dans un pays.':
    'FineoPay PSP is not configured on the server (API key or address missing). Configure it before enabling it for a country.',
  'Solde insuffisant sur ce compte de paiement.':
    'Insufficient balance on this payment account.',
  'Ce montant dépasse la limite autorisée pour ce moyen de paiement.':
    'This amount exceeds the limit allowed for this payment method.',
  'Ce paiement a déjà été envoyé. Vérifiez votre historique.':
    'This payment was already submitted. Check your history.',
  'Le numéro de téléphone est invalide pour ce moyen de paiement. Vérifiez votre numéro.':
    'The phone number is not valid for this payment method. Please check your number.',
  'Cette devise n’est pas acceptée par ce moyen de paiement.':
    'This currency is not accepted by this payment method.',
  'Webhook non configuré.': 'Webhook not configured.',
  'Vous n’avez pas les droits sur les dons de cette branche.':
    'You don’t have access to the donations of this branch.',
  'Vous n’avez pas les droits sur les retraits de cette branche.':
    'You don’t have access to the withdrawals of this branch.',
  'Le numéro Mobile Money doit être au format international, par exemple +2250700000000.':
    'The Mobile Money number must be in international format, for example +2250700000000.',
  'Les coordonnées bancaires (RIB ou IBAN) sont invalides.':
    'The bank details (account number or IBAN) are invalid.',
  'Vous n’avez pas les droits pour retirer le solde de cette branche.':
    'You don’t have the rights to withdraw this branch’s balance.',
  'Les retraits sont réservés aux églises vérifiées.':
    'Withdrawals are reserved for verified churches.',
  'Le montant comporte trop de décimales pour cette devise.':
    'The amount has too many decimals for this currency.',
  'Le montant est inférieur au minimum de retrait de votre pays.':
    'The amount is below the minimum withdrawal for your country.',
  'Le montant est trop faible : après les frais de retrait, il ne resterait rien à verser.':
    'The amount is too low: after the withdrawal fee, nothing would be left to pay out.',
  'Le solde disponible est insuffisant pour ce retrait.':
    'The available balance is not enough for this withdrawal.',
  'Une demande de retrait est déjà en cours pour cette branche.':
    'A withdrawal request is already in progress for this branch.',
  'Une autre opération est en cours sur ce solde. Réessayez dans un instant.':
    'Another operation is in progress on this balance. Please try again in a moment.',
  'Demande de retrait introuvable.': 'Withdrawal request not found.',
  'La période choisie est invalide.': 'The selected period is not valid.',
  'Cette demande a déjà été examinée : elle ne peut plus être annulée.':
    'This request has already been reviewed and can no longer be cancelled.',
  'Choisissez ce pour quoi vous faites un don : un message, un live ou une église.':
    'Choose what you are giving to: a message, a live or a church.',
  'Cette église ne peut pas recevoir de dons pour le moment.':
    'This church can’t receive donations right now.',
  'Cette église ne peut pas recevoir de paiements pour le moment.':
    'This church can’t receive payments right now.',
  'Ce message est introuvable.': 'This message can’t be found.',
  'Cette église est introuvable.': 'This church can’t be found.',
  'Ce don est introuvable.': 'This donation can’t be found.',
  'Le montant doit être un nombre entier.':
    'The amount must be a whole number.',
  'Vous n’avez pas les droits sur les dons de cette église.':
    'You don’t have access to this church’s donations.',
  'Notification invalide.': 'Invalid notification.',
  'Dates hors de la période acceptée.': 'Dates outside the accepted period.',
  'Paiement introuvable.': 'Payment not found.',
  'Montant incohérent.': 'Amount mismatch.',
  'Notification non autorisée.': 'Notification not authorized.',
  // ── Boutique ──
  'Vous n’avez pas les droits sur la boutique de cette église.':
    'You don’t have access to this church’s shop.',
  'Vous n’avez pas les droits sur le stock de cette église.':
    'You don’t have access to this church’s stock.',
  'Vous n’avez pas les droits sur les commandes de cette église.':
    'You don’t have access to this church’s orders.',
  'Vous n’avez pas les droits sur les commandes de cette branche.':
    'You don’t have access to this branch’s orders.',
  'Vous n’avez pas les droits sur le stock de cette branche.':
    'You don’t have access to this branch’s stock.',
  'Ce produit est introuvable.': 'This product could not be found.',
  'Le prix doit être un nombre entier dans la devise de votre pays.':
    'The price must be a whole number in your country’s currency.',
  'Le prix ne peut pas avoir plus de 3 décimales.':
    'The price can’t have more than 3 decimal places.',
  'Ajoutez de 1 à 6 photos (envoyées depuis votre boutique ou par lien https://).':
    'Add 1 to 6 photos (uploaded from your shop or by https:// link).',
  'Ce lien d’image n’est pas valide : utilisez une adresse https:// publique (1000 caractères au maximum, sans identifiant dans le lien).':
    'This image link isn’t valid: use a public https:// address (1,000 characters at most, no credentials in the link).',
  'Ce lien ne mène pas à une image : vérifiez-le et réessayez.':
    'This link doesn’t lead to an image: check it and try again.',
  'Choisissez soit une image envoyée, soit un lien pour le logo, pas les deux.':
    'Choose either an uploaded image or a link for the logo, not both.',
  'Les messages et séries liés doivent appartenir à votre ministère.':
    'Linked messages and series must belong to your ministry.',
  'Pour publier, ajoutez au moins une photo et une variante active.':
    'To publish, add at least one photo and one active variant.',
  'Ce produit a déjà été commandé : archivez-le plutôt que de le supprimer.':
    'This product has already been ordered: archive it instead of deleting it.',
  'Un produit ne peut pas avoir plus de 30 variantes.':
    'A product can’t have more than 30 variants.',
  'Cette variante est introuvable.': 'This variant could not be found.',
  'Un produit publié doit garder au moins une variante active.':
    'A published product must keep at least one active variant.',
  'Un produit doit avoir au moins une variante.':
    'A product must have at least one variant.',
  'Cette variante a déjà été commandée : désactivez-la plutôt que de la supprimer.':
    'This variant has already been ordered: deactivate it instead of deleting it.',
  'Cette branche est introuvable.': 'This branch could not be found.',
  'L’ajustement ne peut pas être nul.': 'The adjustment can’t be zero.',
  'Stock disponible insuffisant pour ce retrait.':
    'Not enough available stock for this removal.',
  'Ce produit n’est plus disponible.': 'This product is no longer available.',
  'Cette église ne peut pas recevoir de commandes pour le moment.':
    'This church can’t receive orders right now.',
  'Vous pouvez commander 3 exemplaire(s) au maximum.':
    'You can order 3 item(s) at most.',
  'Choisissez une branche de retrait de cette église.':
    'Choose a pickup branch of this church.',
  'Stock insuffisant dans cette branche. Choisissez une quantité plus petite ou une autre branche.':
    'Not enough stock in this branch. Choose a smaller quantity or another branch.',
  'Beaucoup de commandes en même temps. Réessayez dans un instant.':
    'Many orders at the same time. Please try again in a moment.',
  'Cette commande est introuvable.': 'This order could not be found.',
  'Cette commande n’est pas à préparer (elle est déjà prête, retirée ou non payée).':
    'This order isn’t waiting to be prepared (it is already ready, picked up or unpaid).',
  'Saisissez le code de retrait ou scannez le QR.':
    'Enter the pickup code or scan the QR code.',
  'Aucune commande ne correspond à ce retrait. Vérifiez le code ou scannez à nouveau.':
    'No order matches this pickup. Check the code or scan again.',
  'Cette commande se retire dans une autre branche.':
    'This order is picked up at another branch.',
  'Cette commande a déjà été retirée.':
    'This order has already been picked up.',

  // ── Notifications push ──
  'Notification introuvable.': 'Notification not found.',
  // ── Mot de passe oublié et vérification de l'e-mail ──
  'Vérifiez votre adresse e-mail pour continuer : un lien vous a été envoyé.':
    'Confirm your email address to continue: a link has been sent to you.',
  'Vérifiez d’abord votre adresse e-mail : un lien vous a été envoyé.':
    'Please confirm your email address first: a link has been sent to you.',
  'Ce lien a expiré. Demandez-en un nouveau.':
    'This link has expired. Please request a new one.',
  'Ce lien a déjà été utilisé. Demandez-en un nouveau si besoin.':
    'This link has already been used. Request a new one if needed.',
  'Ce lien n’est plus valable : un lien plus récent a été envoyé. Utilisez le dernier e-mail reçu.':
    'This link is no longer valid: a more recent one was sent. Use the latest email you received.',
  'Ce lien n’est pas valide. Demandez-en un nouveau.':
    'This link isn’t valid. Please request a new one.',
  'Ajoutez d’abord une adresse e-mail à votre compte.':
    'Please add an email address to your account first.',
  // ── Connexion par code e-mail ──
  'Ce code a expiré. Demandez-en un nouveau.':
    'This code has expired. Please request a new one.',
  'Ce code n’est pas le bon. Vérifiez-le et réessayez.':
    'That code isn’t right. Check it and try again.',
  'Trop d’essais. Demandez un nouveau code.':
    'Too many attempts. Please request a new code.',
  'Cette adresse e-mail est déjà utilisée par un autre compte.':
    'This email address is already used by another account.',
  'Choisissez le pays de votre numéro.':
    'Choose the country of your phone number.',
  'Ce compte est suspendu.': 'This account is suspended.',
  // ── Demandes de prière et mur de prière ──
  'Choisissez l’église qui recevra votre demande.':
    'Choose the church that will receive your request.',
  'Écrivez votre demande de prière.': 'Write your prayer request.',
  'Choisissez qui peut lire votre demande.':
    'Choose who can read your request.',
  'Choisissez comment vous recontacter : appel ou WhatsApp.':
    'Choose how to reach you: call or WhatsApp.',
  'Pour être recontacté(e), la demande ne peut pas être anonyme.':
    'To be contacted, the request can’t be anonymous.',
  'Ajoutez un numéro de téléphone à votre profil pour être recontacté(e).':
    'Add a phone number to your profile to be contacted.',
  'Église introuvable.': 'Church not found.',
  'Ce sujet n’existe pas.': 'This topic doesn’t exist.',
  'Vous avez envoyé 3 demandes de prière aujourd’hui. Vous pourrez en envoyer une nouvelle demain.':
    'You’ve sent 3 prayer requests today. You’ll be able to send a new one tomorrow.',
  'Demande de prière introuvable.': 'Prayer request not found.',
  'Les demandes de prière sont réservées à l’équipe autorisée de cette église.':
    'Prayer requests are reserved for this church’s authorized team.',
  'Cette demande est réservée au pasteur et aux administrateurs.':
    'This request is reserved for the pastor and administrators.',
  'Cette demande est déjà terminée.': 'This request is already completed.',
  'Seuls le pasteur et les administrateurs peuvent confier une demande.':
    'Only the pastor and administrators can assign a request.',
  'Ce membre ne peut pas lire cette demande. Choisissez quelqu’un de l’équipe autorisée.':
    'This member can’t read this request. Choose someone from the authorized team.',
  'Publication introuvable.': 'Post not found.',
  'C’est votre propre demande : les autres fidèles peuvent prier pour vous.':
    'This is your own request: other believers can pray for you.',
  'Vous pouvez retirer votre propre publication à tout moment.':
    'You can remove your own post at any time.',
  'La validation du mur de prière est réservée au pasteur et aux administrateurs.':
    'Approving the prayer wall is reserved for the pastor and administrators.',

  // ── Intercesseurs ──
  'Choisissez une église ou « intercesseurs », pas les deux.':
    'Choose a church or “intercessors”, not both.',
  'Choisissez l’église ou les intercesseurs qui recevront votre demande.':
    'Choose the church or the intercessors who will receive your request.',
  'Pour envoyer votre demande aux intercesseurs, acceptez qu’ils en lisent le texte complet.':
    'To send your request to intercessors, agree that they can read the full text.',
  'Le mur de prière nécessite de choisir une église.':
    'The prayer wall requires choosing a church.',
  'Le recontact est proposé par les églises : choisissez une église pour être recontacté(e).':
    'Follow-up contact is offered by churches: choose a church to be contacted.',
  'Renseignez votre pays dans votre profil pour envoyer votre demande aux intercesseurs.':
    'Add your country to your profile to send your request to intercessors.',
  'Votre profil d’intercesseur doit être validé pour accéder à cette page.':
    'Your intercessor profile must be approved to access this page.',
  'Vous avez déjà un profil d’intercesseur.':
    'You already have an intercessor profile.',
  'Renseignez votre pays dans votre profil pour devenir intercesseur.':
    'Add your country to your profile to become an intercessor.',
  'Vous n’avez pas encore de profil d’intercesseur.':
    'You don’t have an intercessor profile yet.',
  'Intercesseur introuvable.': 'Intercessor not found.',
  'Vous avez déjà écrit un témoignage pour cette demande.':
    'You have already written a testimony for this request.',
  'Vous pourrez témoigner une fois votre prière marquée comme exaucée.':
    'You can share a testimony once your prayer is marked as answered.',
  'Ce témoignage est publié : il ne peut plus être modifié. Vous pouvez le supprimer.':
    'This testimony is published and can no longer be edited. You can delete it.',
  'Aucune modification à enregistrer.': 'There are no changes to save.',
  'Ce témoignage a déjà été modéré.':
    'This testimony has already been moderated.',
  'Seul un témoignage approuvé peut être masqué ou rétabli.':
    'Only an approved testimony can be hidden or restored.',
  'Indiquez le motif du masquage.': 'Give the reason for hiding it.',
  'Vous ne pouvez pas vous signaler vous-même.': 'You can’t report yourself.',
  'Vous avez déjà signalé cet intercesseur.':
    'You have already reported this intercessor.',
  'Vous ne pouvez pas vous engager sur votre propre demande.':
    'You can’t commit to your own request.',
  'Cette demande n’accepte plus de nouveaux intercesseurs.':
    'This request no longer accepts new intercessors.',
  'Vous priez déjà pour ce sujet.': 'You’re already praying for this request.',
  'Ce sujet a déjà atteint son nombre maximum d’intercesseurs.':
    'This request has already reached its maximum number of intercessors.',
  'Vous portez déjà le nombre maximum de sujets en même temps. Terminez-en un avant d’en prendre un autre.':
    'You’re already carrying the maximum number of requests at once. Finish one before taking another.',
  'Engagement introuvable.': 'Commitment not found.',
  'Cet engagement est terminé.': 'This commitment has ended.',
  'Ce créneau est déjà pointé.': 'This time slot is already checked in.',
  'Ce créneau n’est pas encore ouvert : vous pourrez le pointer 30 minutes avant son heure.':
    'This time slot isn’t open yet: you can check it in 30 minutes before its time.',
  'Aucun créneau ouvert pour le moment : un créneau se pointe de 30 minutes avant à 3 heures après son heure.':
    'No time slot is open right now: a slot can be checked in from 30 minutes before to 3 hours after its time.',
  'Aujourd’hui n’est pas un jour de prière de cet engagement.':
    'Today isn’t a prayer day for this commitment.',
  'Cette heure ne fait pas partie des créneaux de cet engagement.':
    'This time isn’t one of this commitment’s slots.',
  'Des intercesseurs prient pour ce sujet. Si vous le supprimez, ils seront prévenus.':
    'Intercessors are praying for this request. If you delete it, they will be notified.',
  'Ce changement de statut n’est pas possible.':
    'This status change isn’t possible.',
  'Indiquez le nom affiché aux fidèles.': 'Enter the name shown to believers.',
  'Présentez-vous en quelques mots.': 'Introduce yourself in a few words.',
  'Expliquez brièvement votre signalement.': 'Briefly explain your report.',
  'Choisissez « une fois » ou « chaque jour ».':
    'Choose “once” or “every day”.',
  'Choisissez de 1 à 3 heures de prière.': 'Choose 1 to 3 prayer times.',
  'Les heures s’écrivent HH:mm, par exemple 06:30.':
    'Times are written HH:mm, for example 06:30.',

  // ── Session, connexion et code SMS ──
  'Pour continuer, connectez-vous en un instant.':
    'To continue, please sign in. It only takes a moment.',
  'Pour continuer, reconnectez-vous en un instant.':
    'To continue, please sign in again. It only takes a moment.',
  'Ce code ne correspond pas ou a expiré. Vérifiez-le ou demandez-en un nouveau.':
    'This code doesn’t match or has expired. Check it or request a new one.',
  'L’e-mail ou le mot de passe ne correspond pas. Vérifiez-les et réessayez.':
    'The email or password doesn’t match. Check them and try again.',
  'Ce mot de passe ne correspond pas. Vérifiez-le et réessayez.':
    'This password doesn’t match. Check it and try again.',
  'Votre mot de passe actuel ne correspond pas. Vérifiez-le et réessayez.':
    'Your current password doesn’t match. Check it and try again.',
  'Saisissez le code reçu par SMS ou votre mot de passe.':
    'Enter the code you received by text message, or your password.',
  'Ajoutez d’abord une adresse e-mail : elle sert d’identifiant avec le mot de passe.':
    'Add an email address first: you’ll use it with your password to sign in.',
  'Ajoutez un numéro de téléphone ou un mot de passe pour confirmer la suppression.':
    'Add a phone number or a password to confirm the deletion.',
  "Ce pays n'est pas disponible.": 'This country isn’t available yet.',

  // ── Accès ──
  'Votre compte est en pause. Écrivez-nous et nous vous aiderons à le réactiver.':
    'Your account is paused. Write to us and we’ll help you reactivate it.',
  'Cet espace est réservé à l’équipe Eclesify.':
    'This area is reserved for the Eclesify team.',
  'Cet espace est réservé à l’équipe de ce ministère.':
    'This area is reserved for this ministry’s team.',
  'Cette action est réservée aux responsables de cette branche.':
    'This action is reserved for the leaders of this branch.',
  'Ce fichier est réservé au ministère qui l’a envoyé.':
    'This file is reserved for the ministry that uploaded it.',
  'Cette médiathèque est réservée à l’équipe de ce ministère.':
    'This media library is reserved for this ministry’s team.',
  'Ce lien a expiré. Actualisez la page pour en obtenir un nouveau.':
    'This link has expired. Refresh the page to get a new one.',
  'Encore un petit pas : votre ministère doit être vérifié par Eclesify avant de publier. Nous vous prévenons dès que c’est fait.':
    'One small step left: Eclesify needs to verify your ministry before you can publish. We’ll let you know as soon as it’s done.',

  // ── Contenus introuvables ──
  'Ce message n’est plus disponible. Découvrez d’autres prédications.':
    'This message is no longer available. Discover other messages.',
  'Ce commentaire n’est plus disponible.':
    'This comment is no longer available.',
  'Ce prédicateur n’est plus disponible. Découvrez d’autres voix inspirantes.':
    'This preacher is no longer available. Discover other inspiring voices.',
  'Ce ministère n’est plus disponible. Découvrez d’autres communautés.':
    'This ministry is no longer available. Discover other communities.',
  'Cette série n’est plus disponible. Découvrez d’autres enseignements.':
    'This series is no longer available. Discover other teachings.',
  'Ce thème n’est plus disponible. Explorez les autres thèmes.':
    'This topic is no longer available. Explore the other topics.',
  'Ce lien de partage n’est plus actif. Retrouvez le message directement dans l’app.':
    'This share link is no longer active. Find the message directly in the app.',
  'Cette branche n’est plus disponible.': 'This branch is no longer available.',
  'Cette personne ne fait plus partie de l’équipe.':
    'This person is no longer part of the team.',
  'Ce document n’est plus disponible.': 'This document is no longer available.',
  'Ce compte n’est plus disponible.': 'This account is no longer available.',
  'Cette sélection n’est plus disponible.':
    'This collection is no longer available.',
  'Eclesify n’est pas encore disponible dans ce pays. Nous y travaillons !':
    'Eclesify isn’t available in this country yet. We’re working on it!',
  'Témoignage introuvable.': 'This testimony is no longer available.',
  'Prédication introuvable.':
    'This message is no longer available. Discover other messages.',
  'Ce live est introuvable.': 'This live stream is no longer available.',

  // ── Doublons ──
  'Bonne nouvelle : vous avez déjà un compte avec cet e-mail. Connectez-vous simplement.':
    'Good news: you already have an account with this email. Just sign in.',
  'Cette adresse e-mail est déjà associée à un compte. Essayez-en une autre.':
    'This email address is already linked to an account. Try another one.',
  'Ce numéro est déjà associé à un autre compte. Essayez-en un autre.':
    'This number is already linked to another account. Try another one.',
  'C’est noté : ce commentaire est déjà publié.':
    'Got it: this comment is already posted.',
  'Cette adresse est déjà utilisée. Essayez une variante.':
    'This address is already taken. Try a variation.',

  // ── Fichiers ──
  'Ajoutez un fichier pour continuer.': 'Add a file to continue.',
  'Ce type de fichier n’est pas pris en charge. Essayez un autre format.':
    'This file type isn’t supported. Try another format.',
  'Ce fichier semble endommagé ou mal nommé. Essayez avec un autre fichier.':
    'This file looks damaged or misnamed. Try another file.',
  'Cette image n’a pas pu être lue. Essayez avec une autre photo.':
    'We couldn’t read this image. Try another photo.',
  'Ce fichier audio ou vidéo n’est pas utilisable. Choisissez-en un autre dans la médiathèque.':
    'This audio or video file can’t be used. Choose another one from the media library.',
  'Cette image de couverture n’est pas utilisable. Choisissez-en une autre.':
    'This cover image can’t be used. Choose another one.',
  'L’image de couverture se prépare encore. Réessayez dans quelques secondes.':
    'The cover image is still being prepared. Try again in a few seconds.',
  'Format non accepté : JPEG, PNG ou WebP uniquement.':
    'This format isn’t supported: JPEG, PNG or WebP only.',

  // ── Commentaires ──
  'Les commentaires sont désactivés pour ce message, mais vous pouvez toujours l’écouter et le partager.':
    'Comments are turned off for this message, but you can still listen to it and share it.',
  'Un commentaire se modifie dans les 15 minutes qui suivent sa publication. Vous pouvez en publier un nouveau.':
    'A comment can be edited within 15 minutes of posting. You can post a new one.',
  'Ce commentaire a été masqué par la modération.':
    'This comment was hidden by moderation.',
  'Ce commentaire ne peut plus recevoir de réponses.':
    'This comment can no longer receive replies.',
  "Seul l'auteur peut modifier ce commentaire.":
    'Only the author can edit this comment.',
  "Vous n'avez pas le droit de supprimer ce commentaire.":
    'You can’t delete this comment.',
  'Vous ne pouvez pas signaler votre propre commentaire.':
    'You can’t report your own comment.',

  // ── Témoignages, « Ce message m'a aidé », réactions ──
  'Fichier introuvable.': 'This file is no longer available.',
  'Le fichier envoyé ne correspond pas au format choisi.':
    'The file you sent doesn’t match the chosen format.',
  'Ce fichier n’a pas pu être traité. Enregistrez-le de nouveau puis réessayez.':
    'This file couldn’t be processed. Record it again and try once more.',
  'Ce fichier est déjà joint à un autre témoignage.':
    'This file is already attached to another testimony.',
  'Une note vocale ou une vidéo ne peut pas être anonyme : votre voix ou votre visage sera reconnaissable.':
    'A voice note or a video can’t be anonymous: your voice or face would be recognizable.',
  'Envoyez d’abord votre note vocale ou votre vidéo, puis joignez-la à votre témoignage.':
    'Upload your voice note or video first, then attach it to your testimony.',
  'Pour partager votre voix ou votre visage, cochez la case de consentement.':
    'To share your voice or your face, please tick the consent box.',
  'Choisissez la note vocale ou la vidéo pour joindre ce fichier.':
    'Choose voice note or video to attach this file.',
  'Cet épisode ne fait pas partie de la série.':
    'This episode isn’t part of the series.',
  'Écoutez au moins 80 % de ce message pour témoigner, ou indiquez que vous étiez présent(e) au culte.':
    'Listen to at least 80% of this message to share a testimony, or tell us you were at the service.',
  'Votre note vocale dépasse 2 minutes. Raccourcissez-la puis réessayez.':
    'Your voice note is longer than 2 minutes. Shorten it and try again.',
  'Votre vidéo dépasse 90 secondes. Raccourcissez-la puis réessayez.':
    'Your video is longer than 90 seconds. Shorten it and try again.',
  'La note vocale ou la vidéo est encore en cours de traitement. Réessayez dans un instant.':
    'The voice note or video is still being processed. Please try again in a moment.',
  'Choisissez une note vocale ou une vidéo.': 'Choose a voice note or a video.',
  'Merci pour vos témoignages ! Vous en avez partagé plusieurs en peu de temps : réessayez dans un moment.':
    'Thank you for your testimonies! You’ve shared several in a short time: please try again in a moment.',
  'Vous ne pouvez pas signaler votre propre témoignage.':
    'You can’t report your own testimony.',
  'Vous avez réagi à beaucoup de messages en peu de temps. Patientez une minute puis réessayez.':
    'You’ve reacted to many messages in a short time. Wait a minute, then try again.',
  "Une des raisons choisies n'est pas reconnue.":
    'One of the reasons you chose isn’t recognized.',
  'Vous ne pouvez pas vous suivre vous-même.': 'You can’t follow yourself.',

  // ── Back-office des églises : compte et équipe ──
  'Le compte Super Admin ne peut pas être supprimé depuis l’application.':
    'The Super Admin account can’t be deleted from the app.',
  'Cette branche est désactivée.': 'This branch is deactivated.',
  "Le rôle administrateur s'attribue uniquement sur l'église mère.":
    'The administrator role can only be given on the main church.',
  "Impossible de retirer le dernier administrateur de l'organisation.":
    'The ministry’s last administrator can’t be removed. Name another administrator first.',
  "Ce prédicateur n'appartient pas à l'équipe de l'organisation.":
    'This preacher isn’t part of the ministry’s team.',

  'Seul un administrateur de l’organisation peut nommer un administrateur.':
    'Only a ministry administrator can appoint an administrator.',
  'Seul un administrateur de l’organisation peut retirer un administrateur.':
    'Only a ministry administrator can remove an administrator.',

  // ── Branches ──
  "La branche parente n'appartient pas à cette organisation.":
    'The parent branch doesn’t belong to this ministry.',
  'La branche parente est désactivée.': 'The parent branch is deactivated.',
  "L'église mère ne peut pas être déplacée.": 'The main church can’t be moved.',
  'Une branche ne peut pas être placée sous elle-même ou sous une de ses sous-branches.':
    'A branch can’t be placed under itself or under one of its sub-branches.',
  "L'église mère ne peut pas être désactivée.":
    'The main church can’t be deactivated.',
  "Désactivez d'abord les sous-branches de cette branche.":
    'Deactivate this branch’s sub-branches first.',

  // ── Vérification du ministère et logo ──
  'Format non accepté : envoyez un PDF ou une photo (JPEG ou PNG).':
    'This format isn’t supported: send a PDF or a photo (JPEG or PNG).',
  'Votre ministère est vérifié : ses pièces ne peuvent plus être supprimées.':
    'Your ministry is verified: its documents can no longer be deleted.',
  'Cette pièce a été acceptée : elle ne peut plus être supprimée.':
    'This document has been accepted: it can no longer be deleted.',
  'Indiquez le motif (3 caractères au moins).':
    'Give a reason (at least 3 characters).',
  'Logo invalide : choisissez une image JPEG, PNG ou WebP envoyée par ce ministère.':
    'This logo can’t be used: choose a JPEG, PNG or WebP image uploaded by this ministry.',

  // ── Messages (enseignements) ──
  'Un enseignement archivé ne peut pas être modifié.':
    'An archived message can’t be edited.',
  // ── Doublage humain ──
  'Cette langue de doublage n’existe pas.':
    'This dubbing language doesn’t exist.',
  'Cette piste doublée n’existe pas.': 'This dubbed track doesn’t exist.',
  'Le doublage n’est pas disponible pour le moment.':
    'Dubbing isn’t available right now.',
  'Le doublage ne gère que les messages en français ou en anglais.':
    'Dubbing only supports messages in French or English.',
  'Le doublage doit être dans l’autre langue du message.':
    'The dubbing must be in the other language of the message.',
  'Le message est encore en cours d’optimisation : réessayez dans quelques minutes.':
    'The message is still being optimized: try again in a few minutes.',
  'Enregistrement introuvable : envoyez d’abord le fichier audio du doublage.':
    'Recording not found: upload the dubbing audio file first.',
  'Cet enregistrement est illisible : envoyez un autre fichier audio.':
    'This recording can’t be read: upload another audio file.',
  'L’enregistrement est encore en cours de traitement : réessayez dans quelques secondes.':
    'The recording is still being processed: try again in a few seconds.',
  'La durée du message est inconnue : le doublage est impossible.':
    'The message duration is unknown: dubbing isn’t possible.',
  'Cet enregistrement sert déjà à une autre piste.':
    'This recording is already used by another track.',
  'Cette piste est en cours de traitement : réessayez dans quelques minutes.':
    'This track is being processed: try again in a few minutes.',
  'L’enregistrement n’est plus disponible : envoyez-le de nouveau.':
    'The recording is no longer available: upload it again.',
  'Cette piste n’est pas prête : relancez son traitement avant de la publier.':
    'This track isn’t ready: reprocess it before publishing.',
  'Le message n’est plus prêt pour le doublage.':
    'The message is no longer ready for dubbing.',
  'L’enregistrement de la voix n’est plus disponible.':
    'The voice recording is no longer available.',
  'Le traitement de la piste a échoué. Réessayez plus tard.':
    'Processing the track failed. Try again later.',
  'Un enregistrement de doublage doit être un fichier audio.':
    'A dubbing recording must be an audio file.',
  // ── Doublage automatique ──
  'Le doublage automatique n’est pas disponible pour le moment.':
    'Automatic dubbing isn’t available right now.',
  'Une voix enregistrée par l’église existe déjà pour cette langue : supprimez-la avant de lancer le doublage automatique.':
    'A voice recorded by the church already exists for this language: delete it before starting automatic dubbing.',
  'Le calage ne s’applique qu’à une voix enregistrée par l’église.':
    'Timing adjustment only applies to a voice recorded by the church.',
  'Écoutez le doublage automatique avant de le publier.':
    'Listen to the automatic dubbing before publishing it.',
  'La voix de synthèse n’est pas installée sur le serveur.':
    'The synthetic voice isn’t installed on the server.',
  'Les sous-titres de cette langue sont vides : rien à lire.':
    'The subtitles in this language are empty: nothing to read.',
  'La voix de synthèse a échoué.': 'The synthetic voice failed.',
  'La voix de synthèse n’est pas lisible.':
    'The synthetic voice output can’t be read.',
  // ── Sous-titres automatiques ──
  'Cette langue de sous-titres n’existe pas.':
    'This subtitle language doesn’t exist.',
  'Cet enseignement n’a pas de fichier audio ou vidéo.':
    'This message has no audio or video file.',
  'Cette piste de sous-titres n’existe pas.':
    'This subtitle track doesn’t exist.',
  'Les sous-titres automatiques ne sont pas disponibles pour le moment.':
    'Automatic subtitles aren’t available right now.',
  'Les sous-titres automatiques ne gèrent que le français et l’anglais.':
    'Automatic subtitles only support French and English.',
  'Le fichier du message n’est pas encore prêt.':
    'The message file isn’t ready yet.',
  'Les sous-titres sont déjà en cours de génération.':
    'Subtitles are already being generated.',
  'Ces sous-titres ne sont pas disponibles.':
    'These subtitles aren’t available.',
  'Ajoutez au moins un sous-titre.': 'Add at least one subtitle.',
  'Le message n’est plus disponible.': 'The message is no longer available.',
  'La langue du message n’est pas prise en charge (français ou anglais).':
    'The message language isn’t supported (French or English).',
  'La transcription n’est pas installée sur le serveur.':
    'Transcription isn’t installed on the server.',
  'Le son du message n’a pas pu être extrait.':
    'The audio of the message couldn’t be extracted.',
  'La transcription a échoué.': 'Transcription failed.',
  'La transcription n’a produit aucun résultat.':
    'Transcription produced no result.',
  'Aucune parole n’a été reconnue.': 'No speech was recognized.',
  'La traduction n’est pas configurée sur le serveur.':
    'Translation isn’t configured on the server.',
  'La traduction est momentanément saturée. Nouvel essai plus tard.':
    'Translation is temporarily overloaded. It will be retried later.',
  'Le service de traduction est injoignable.':
    'The translation service can’t be reached.',
  'Le service de traduction est momentanément indisponible.':
    'The translation service is temporarily unavailable.',
  'La traduction automatique a été refusée par le service (configuration).':
    'Automatic translation was rejected by the service (configuration).',
  'La traduction automatique a renvoyé un résultat incohérent.':
    'Automatic translation returned an inconsistent result.',
  'Le service de traduction a refusé de traduire ce passage.':
    'The translation service declined to translate a passage.',
  'La traduction d’un lot a été tronquée.':
    'The translation of a batch was cut short.',
  'La traduction est vide.': 'The translation is empty.',
  'La traduction n’est pas lisible.': 'The translation isn’t readable.',
  'Une erreur inattendue est survenue. Réessayez plus tard.':
    'An unexpected error occurred. Please try again later.',
  'Seul un brouillon ou un enseignement archivé peut être publié.':
    'Only a draft or an archived message can be published.',
  'La date de publication programmée doit être dans le futur.':
    'The scheduled publication date must be in the future.',
  'Seul le prédicateur ou un responsable de la branche peut modifier cet enseignement.':
    'Only the preacher or a branch leader can edit this message.',
  "Cet enseignement n'est pas en attente.":
    'This message isn’t awaiting approval.',
  'Seul un responsable peut publier au nom d’un autre prédicateur.':
    'Only a leader can publish on behalf of another preacher.',
  "Ce prédicateur n'a pas de rôle dans cette branche.":
    'This preacher has no role in this branch.',
  'Trois thèmes au maximum.': 'Three topics at most.',
  'Thème inconnu ou désactivé.':
    'This topic isn’t recognized or is no longer active.',
  'La série doit appartenir à la même branche.':
    'The series must belong to the same branch.',
  'La liste doit contenir exactement les épisodes de la série.':
    'The list must contain exactly the episodes of the series.',
  'Certains épisodes ne sont pas des brouillons de cette série.':
    'Some episodes aren’t drafts of this series.',
  'Aucun brouillon à publier dans cette série.':
    'There are no drafts to publish in this series.',
  "Le fichier audio n'a pas pu être traité : envoyez-en un autre.":
    'The audio file couldn’t be processed: upload another one.',
  'Le fichier audio est encore en cours de traitement.':
    'The audio file is still being processed.',
  "Ce lien YouTube n'est pas reconnu. Collez le lien de la vidéo (youtube.com/watch?v=… ou youtu.be/…).":
    'This YouTube link is not recognized. Paste the video link (youtube.com/watch?v=… or youtu.be/…).',
  'Ce lien YouTube ne désigne pas une vidéo : collez le lien d’une vidéo précise (youtube.com/watch?v=… ou youtu.be/…), pas celui d’une chaîne ou d’une playlist.':
    'This YouTube link is not a video: paste the link of a specific video (youtube.com/watch?v=… or youtu.be/…), not a channel or playlist.',
  'Ajoutez un fichier audio avant de publier.':
    'Add an audio file before publishing.',
  // ── Films, documentaires, dramas ──
  'Un film, un documentaire ou un drama doit être une vidéo.':
    'A film, documentary or drama must be a video.',
  "Choisissez la mention d'âge avant de publier.":
    'Choose the age rating before publishing.',
  'Attestez que votre ministère détient les droits de diffusion avant de publier.':
    'Confirm that your ministry holds the broadcasting rights before publishing.',
  'Un épisode de drama doit appartenir à un drama.':
    'A drama episode must belong to a drama.',
  'Les films, documentaires et dramas sont réservés aux ministères.':
    'Films, documentaries and dramas are reserved for ministries.',
  "Image de l'affiche invalide.": 'Invalid poster image.',
  "Image de l'affiche illisible ou corrompue : choisissez-en une autre.":
    'The poster image is unreadable or corrupted: choose another one.',
  "Ce contenu n'attend pas de validation.":
    'This content is not awaiting review.',
  // ── Import d'enseignements ──
  'Seul un podcast se vérifie.': 'Only a podcast can be verified.',
  'Confirmez que votre ministère détient les droits sur ces enseignements.':
    'Confirm that your ministry owns the rights to these teachings.',
  'Import introuvable.': 'Import not found.',
  'Collez le lien complet du flux RSS (https://…).':
    'Paste the full RSS feed link (https://…).',
  'Chaque lien doit commencer par https://':
    'Each link must start with https://',
  'Ce lien n’est pas valide.': 'This link is not valid.',
  'Seuls les liens http et https sont acceptés.':
    'Only http and https links are accepted.',
  'Ce lien n’est pas accepté.': 'This link is not accepted.',
  'Ce site est introuvable. Vérifiez le lien.':
    'This site could not be found. Check the link.',
  'Le téléchargement a pris trop de temps.': 'The download took too long.',
  'Fichier introuvable à cette adresse.': 'No file found at this address.',
  'Accès refusé : le fichier doit être public (partagé à « Tous les utilisateurs disposant du lien »).':
    'Access denied: the file must be public (shared with “Anyone with the link”).',
  'Redirection invalide.': 'Invalid redirect.',
  'Trop de redirections.': 'Too many redirects.',
  'Ce flux est trop volumineux.': 'This feed is too large.',
  'Ce lien ne mène pas à un flux de podcast (RSS).':
    'This link does not lead to a podcast (RSS) feed.',
  'Ce lien ne mène pas à un flux de podcast (RSS). Copiez le lien « RSS » donné par votre hébergeur de podcast.':
    'This link does not lead to a podcast (RSS) feed. Copy the “RSS” link given by your podcast host.',
  'Indiquez la date du message au format AAAA-MM-JJ.':
    'Enter the message date in the YYYY-MM-DD format.',
  'theme : slug de thème invalide.': 'This topic isn’t recognized.',

  // ── Séries et envoi groupé ──
  'Cette série contient encore des enseignements : retirez-les ou archivez-les dans une autre série avant de la supprimer.':
    'This series still contains messages: remove them or move them to another series before deleting it.',
  'La liste doit contenir exactement les enseignements de la série.':
    'The list must contain exactly the messages of the series.',
  'Le même fichier apparaît dans deux épisodes : retirez le doublon.':
    'The same file appears in two episodes: remove the duplicate.',
  'Aucun envoi en cours pour cette série : il a peut-être déjà été envoyé.':
    'There’s no upload in progress for this series: it may already have been sent.',
  'Ajoutez au moins un épisode avant d’envoyer.':
    'Add at least one episode before sending.',
  'La liste des épisodes a changé entre-temps : vérifiez-la puis renvoyez.':
    'The episode list has changed in the meantime: check it, then send again.',

  // ── Médiathèque ──
  'Image de couverture illisible ou corrompue : choisissez-en une autre.':
    'We couldn’t read this cover image: choose another one.',
  "Seul l'administrateur du ministère ou la personne qui a envoyé ce fichier peut le gérer.":
    'Only the ministry administrator or the person who uploaded this file can manage it.',
  'Seul un audio ou une vidéo en échec peut être relancé.':
    'Only a failed audio or video can be retried.',
  'Ce fichier est en cours de traitement : réessayez dans quelques minutes.':
    'This file is being processed: try again in a few minutes.',

  // ── Lives ──
  "Ce lien n'est pas reconnu. Collez le lien du live tel qu'il apparaît sur YouTube (youtube.com/watch… ou youtu.be/…), Facebook (…/videos/… ou fb.watch/…) ou TikTok (tiktok.com/@compte/live).":
    'This link isn’t recognized. Paste the live link as it appears on YouTube (youtube.com/watch… or youtu.be/…), Facebook (…/videos/… or fb.watch/…) or TikTok (tiktok.com/@account/live).',
  "Ce live n'est plus disponible. Il a peut-être été retiré par l'église.":
    'This live is no longer available. The church may have removed it.',
  "Cette branche n'appartient pas à ce ministère ou n'est plus active.":
    'This branch doesn’t belong to this ministry or is no longer active.',
  "Vous n'avez pas les droits pour gérer les lives de ce ministère.":
    'You don’t have permission to manage this ministry’s lives.',
  "L'heure prévue est déjà passée : choisissez une date à venir, ou « Maintenant ».":
    'The scheduled time has already passed: choose an upcoming date, or “Now”.',
  "L'heure prévue est trop lointaine : programmez le live dans l'année qui vient.":
    'The scheduled time is too far away: schedule the live within the next year.',
  'Indiquez la date et l’heure du live, ou choisissez « Maintenant ».':
    'Enter the date and time of the live, or choose “Now”.',
  'Ce live est déjà en direct : inutile de le reprogrammer.':
    'This live is already on air: no need to reschedule it.',
  'Ce live est terminé : créez un nouveau live pour le reprogrammer.':
    'This live has ended: create a new live to schedule it again.',
  'Ce live est terminé. Pour une nouvelle diffusion, créez un nouveau live.':
    'This live has ended. For a new broadcast, create a new live.',
  "Indiquez le motif du refus : il sera communiqué à l'église.":
    'Give the reason for declining: it will be shared with the church.',
  'Collez le lien du live.': 'Paste the live link.',
  'Ce lien est trop long.': 'This link is too long.',
  'Donnez un titre au live (2 caractères minimum).':
    'Give the live a title (at least 2 characters).',
  'Le titre est trop long (160 caractères maximum).':
    'The title is too long (160 characters max).',
  'La description est trop longue (2000 caractères maximum).':
    'The description is too long (2,000 characters max).',
  'Date et heure du live invalides.':
    'The date and time of the live aren’t valid.',
  'Indiquez le motif du masquage (3 caractères minimum).':
    'Give the reason for hiding it (at least 3 characters).',
  'Le motif est trop long (500 caractères maximum).':
    'The reason is too long (500 characters max).',
  'Indiquez le motif du refus.': 'Give the reason for declining.',
  'Indiquez le motif du refus (3 caractères minimum).':
    'Give the reason for declining (at least 3 characters).',

  // ── Modération des commentaires ──
  "Vous n'avez pas le droit de modérer les commentaires de cette organisation.":
    'You don’t have permission to moderate this ministry’s comments.',
  "Vous n'avez pas le droit de modérer ce commentaire.":
    'You don’t have permission to moderate this comment.',
  "Ce commentaire n'est pas masqué.": 'This comment isn’t hidden.',
  'Seul un commentaire principal peut être épinglé.':
    'Only a top-level comment can be pinned.',
  'Un commentaire masqué ne peut pas être épinglé.':
    'A hidden comment can’t be pinned.',
  'Le commentaire est vide.': 'The comment is empty.',

  // ── Témoignages côté église et statistiques ──
  "Merci pour votre cœur ! Comme vous faites partie de l'équipe de cette église, vous ne pouvez pas publier de témoignage sur ses prédications. Votre « m'a aidé » reste bien sûr possible.":
    'Thank you for your heart! As a member of this church’s team, you can’t post a testimony on its messages. You can of course still say it helped you.',
  "Ces statistiques sont réservées à l'équipe de l'église.":
    'These statistics are reserved for the church’s team.',
  "La relecture des témoignages est réservée aux responsables et prédicateurs de l'église.":
    'Reviewing testimonies is reserved for the church’s leaders and preachers.',
  'Indiquez le motif du refus : il aidera le fidèle à comprendre.':
    'Give the reason for declining: it will help the believer understand.',
  "Ce témoignage a été retiré par l'équipe Eclesify : il ne peut pas être republié depuis l'église.":
    'This testimony was removed by the Eclesify team: it can’t be republished by the church.',
  'Indiquez le motif du masquage : il sera visible par l’église.':
    'Give the reason for hiding it: the church will see it.',
  'Choisissez ce que ce message vous a apporté.':
    'Choose what this message brought you.',
  'Choisissez au moins une raison.': 'Choose at least one reason.',

  // ── Messages personnalisés des DTO ──
  'Code invalide.': 'This code isn’t valid.',
  'Date invalide (format ISO 8601).': 'Invalid date (ISO 8601 format).',
  'Code SMS invalide.': 'This text message code isn’t valid.',
  'Adresse e-mail invalide.': 'This email address isn’t valid.',
  'nonEmpty : true ou false.': 'Choose true or false.',
  'Indiquez true ou false.': 'Choose true or false.',
  'Plateforme inconnue : YouTube, Facebook ou TikTok.':
    'Unknown platform: YouTube, Facebook or TikTok.',
  'Donnez un titre au live.': 'Give the live a title.',
  'Branche invalide.': 'This branch isn’t valid.',
  'Statut attendu : LIVE ou SCHEDULED.': 'Expected status: LIVE or SCHEDULED.',
  'Statut attendu : SCHEDULED, LIVE ou ENDED.':
    'Expected status: SCHEDULED, LIVE or ENDED.',
  'Action attendue : end, hide ou unhide.':
    'Expected action: end, hide or unhide.',
  'Action attendue : approve ou reject.': 'Expected action: approve or reject.',
  'action : format invalide.': 'The action format isn’t valid.',
  'slug : minuscules, chiffres et tirets uniquement.':
    'Web address: lowercase letters, numbers and hyphens only.',
  'iconKey : minuscules, chiffres et tirets uniquement.':
    'Icon: lowercase letters, numbers and hyphens only.',

  // ── Console (pays) et connexion ──
  'Le montant minimum doit être inférieur au montant maximum.':
    'The minimum amount must be lower than the maximum amount.',
  'Le code reçu par e-mail compte 6 chiffres.':
    'The code you received by email has 6 digits.',

  // ── Erreurs de base de données (prismaErrorToHttp) ──
  'Un des textes est un peu long. Raccourcissez-le puis réessayez.':
    'One of the texts is a little long. Shorten it and try again.',
  'Un élément lié n’est plus disponible. Actualisez la page puis réessayez.':
    'A linked item is no longer available. Refresh the page and try again.',
  'Cet élément n’est plus disponible. Actualisez la page pour voir la dernière version.':
    'This item is no longer available. Refresh the page to see the latest version.',
  'Plusieurs modifications sont arrivées en même temps. Réessayez dans un instant.':
    'Several changes arrived at the same time. Try again in a moment.',

  // ── Offrandes aux intercesseurs, vérification d’identité, retraits ──
  'Vous pourrez faire une offrande une fois votre prière exaucée et votre témoignage écrit.':
    'You can make an offering once your prayer is answered and your testimony is written.',
  'Écrivez d’abord votre témoignage d’exaucement pour pouvoir faire une offrande.':
    'Write your answered-prayer testimony first to be able to make an offering.',
  'Cet intercesseur n’a pas prié pour ce sujet.':
    'This intercessor did not pray for this request.',
  'Cet intercesseur ne peut pas recevoir d’offrande pour le moment.':
    'This intercessor can’t receive an offering right now.',
  'Vous ne pouvez pas vous faire une offrande à vous-même.':
    'You can’t make an offering to yourself.',
  'Les offrandes ne sont pas encore disponibles dans le pays de cet intercesseur.':
    'Offerings are not yet available in this intercessor’s country.',
  'Cette offrande est introuvable.': 'This offering can’t be found.',
  'Votre profil d’intercesseur doit être validé pour retirer votre solde.':
    'Your intercessor profile must be approved before you can withdraw your balance.',
  'Faites vérifier votre identité avant votre premier retrait.':
    'Have your identity verified before your first withdrawal.',
  'Votre vérification d’identité est en cours d’examen. Vous pourrez retirer votre solde une fois validée.':
    'Your identity check is being reviewed. You will be able to withdraw your balance once it is approved.',
  'Votre vérification d’identité a été refusée. Renvoyez vos informations pour pouvoir retirer votre solde.':
    'Your identity check was declined. Send your details again to be able to withdraw your balance.',
  'Une demande de retrait est déjà en cours.':
    'A withdrawal request is already in progress.',
  'Votre profil d’intercesseur doit être validé pour vérifier votre identité.':
    'Your intercessor profile must be approved before you can verify your identity.',
  'Votre identité est déjà vérifiée.': 'Your identity is already verified.',
  'Ajoutez votre selfie.': 'Add your selfie.',

  // ── Villes (listes déroulantes, Super Admin) ──
  'Indiquez le nom de la ville.': 'Enter the city name.',
  'Ville introuvable.': 'City not found.',
  'Cette ville existe déjà.': 'This city already exists.',
  'Pays introuvable.': 'Country not found.',

  // ── Serviteurs de Dieu ──
  'Vous avez déjà un profil de serviteur.':
    'You already have a servant profile.',
  'Renseignez votre pays dans votre profil pour devenir serviteur.':
    'Add your country to your profile to become a servant.',
  'Votre profil de serviteur est suspendu : il ne peut pas être modifié.':
    'Your servant profile is suspended: it can’t be edited.',
  'La réactivation ne concerne que les profils suspendus parce que vous prêchiez dans une église.':
    'Reactivation only applies to profiles suspended because you were preaching in a church.',
  'Vous n’avez pas encore de profil de serviteur.':
    'You don’t have a servant profile yet.',
  'Serviteur introuvable.': 'Servant not found.',
  'Vous avez déjà signalé ce serviteur.':
    'You have already reported this servant.',
  // ── Chaîne et publication du serviteur ──
  'Votre profil de serviteur est en cours de vérification : vous pourrez publier dès sa validation.':
    'Your servant profile is being reviewed: you will be able to publish once it is approved.',
  'Votre demande de serviteur n’a pas été retenue : vous ne pouvez pas publier.':
    'Your servant request was not approved: you cannot publish.',
  'Votre profil de serviteur est suspendu : vous ne pouvez pas publier.':
    'Your servant profile is suspended: you cannot publish.',
  'Choisissez une série existante ou créez-en une nouvelle, pas les deux.':
    'Choose an existing series or create a new one, not both.',
  'Seul un enseignement publié peut être retiré de la publication.':
    'Only a published teaching can be taken down.',
  'Seul un brouillon peut être supprimé. Retirez plutôt les enseignements publiés de la publication.':
    'Only a draft can be deleted. Take published teachings down instead.',
  'Ce fichier est déjà utilisé par un autre enseignement.':
    'This file is already used by another teaching.',
  'Les dons ne sont pas ouverts pour ce contenu.':
    'Donations are not open for this content.',
  'Cette chaîne est celle d’un serviteur de Dieu : elle se gère depuis sa fiche de serviteur.':
    'This channel belongs to a servant of God: it is managed from the servant’s record.',
  'Vous ne pouvez pas signaler votre propre enseignement.':
    'You cannot report your own teaching.',
  'Vous avez déjà signalé cet enseignement.':
    'You have already reported this teaching.',
  'Choisissez un audio, une vidéo ou une image.':
    'Choose an audio, a video or an image.',
  'Choisissez série ou podcast.': 'Choose series or podcast.',
  'Donnez un titre à votre série ou podcast.':
    'Give your series or podcast a title.',
  'Donnez un titre à votre enseignement.': 'Give your teaching a title.',
  'Ajoutez d’abord le fichier audio ou vidéo.':
    'Add the audio or video file first.',
  'Indiquez si vous publiez maintenant ou non.':
    'Say whether you are publishing now or not.',
  'Ce type de ministère n’est plus proposé. Choisissez-en un autre.':
    'This type of ministry is no longer offered. Choose another one.',
  'Un de vos liens n’est pas valide : collez l’adresse complète, qui commence par https://.':
    'One of your links isn’t valid: paste the full address, starting with https://.',
  'Choisissez votre ministère : pasteur, prophète…':
    'Choose your ministry: pastor, prophet…',
  'Indiquez votre nom public.': 'Enter your public name.',
  'Présentez votre ministère en quelques mots.':
    'Describe your ministry in a few words.',
  'Confirmez que vous ne dirigez aucune église et n’y prêchez pas. Sinon, inscrivez votre ministère sur pro.eclesify.com.':
    'Confirm that you don’t lead or preach in any church. Otherwise, register your ministry on pro.eclesify.com.',
  'Indiquez vos nom et prénoms, comme sur votre pièce.':
    'Enter your full name, as shown on your ID.',
  'L’identifiant ne contient que des minuscules, chiffres et tirets.':
    'The identifier may only contain lowercase letters, digits and hyphens.',
  'Écrivez votre témoignage, ou joignez une note vocale ou une vidéo.':
    'Write your testimony, or attach a voice note or a video.',
  'Photo trop lourde : 5 Mo maximum.': 'Photo too large: 5 MB maximum.',
  'Le contenu du fichier ne correspond pas à son type.':
    'The file content doesn’t match its type.',
  'Image illisible ou corrompue.': 'The image is unreadable or corrupted.',
  'Indiquez votre nom et vos prénoms.': 'Enter your full name.',
  'Indiquez le numéro de votre pièce d’identité.':
    'Enter your ID document number.',
  'Vérification d’identité introuvable.': 'Identity check not found.',
  'Choisissez « vérifié » ou « refusé ».': 'Choose “verified” or “declined”.',
  'Cette vérification n’est plus dans l’état attendu : actualisez la page.':
    'This check is no longer in the expected state: refresh the page.',
  'Votre portefeuille d’intercesseur contient encore un solde. Retirez-le avant de supprimer votre compte.':
    'Your intercessor wallet still holds a balance. Withdraw it before deleting your account.',
};

const MEDIA_KINDS_EN: Record<string, string> = {
  'un audio (MP3, M4A, AAC, WAV)': 'an audio file (MP3, M4A, AAC, WAV)',
  'une vidéo (MP4, MOV, WebM)': 'a video (MP4, MOV, WebM)',
  'un PDF ou une photo (JPEG, PNG)': 'a PDF or a photo (JPEG, PNG)',
  'une image (JPEG, PNG, WebP)': 'an image (JPEG, PNG, WebP)',
  'un autre fichier': 'another file',
};

const PERIODS_EN: Record<string, string> = { minute: 'minute', heure: 'hour' };

/** Messages français à valeur variable → anglais. */
export const EN_PATTERNS: Array<[RegExp, (...m: string[]) => string]> = [
  [
    /^Les sous-titres en (\S+) ne sont pas encore prêts : le doublage automatique lit leur traduction\.$/,
    (_, lang) =>
      `The ${lang === 'français' ? 'French' : 'English'} subtitles aren’t ready yet: automatic dubbing reads their translation.`,
  ],
  [
    /^Les sous-titres en (\S+) n’existent plus : générez-les avant le doublage automatique\.$/,
    (_, lang) =>
      `The ${lang === 'français' ? 'French' : 'English'} subtitles no longer exist: generate them before automatic dubbing.`,
  ],
  [
    /^Vous prêchez dans l’église (.+) : votre ministère passe par cette église, sur pro\.eclesify\.com\.$/,
    (_, church) =>
      `You preach in ${church}: your ministry goes through this church, on pro.eclesify.com.`,
  ],
  [
    /^La durée de l’enregistrement \((.+)\) est trop différente de celle du message \((.+)\)\. Écart accepté : (\d+) s\.$/,
    (_, rec, msg, tol) =>
      `The recording length (${rec}) is too different from the message length (${msg}). Allowed difference: ${tol} s.`,
  ],
  [
    /^Pas plus de (\d+) sous-titres\.$/,
    (_, max) => `${max} subtitles at most.`,
  ],
  [
    /^Sous-titre (\d+) : la fin doit suivre le début\.$/,
    (_, n) => `Subtitle ${n}: the end must come after the start.`,
  ],
  [
    /^Sous-titre (\d+) : les temps doivent être croissants\.$/,
    (_, n) => `Subtitle ${n}: times must be increasing.`,
  ],
  [
    /^Sous-titre (\d+) : dépasse la durée du message\.$/,
    (_, n) => `Subtitle ${n}: goes past the end of the message.`,
  ],
  [
    /^Sous-titre (\d+) : le texte doit faire de 1 à (\d+) caractères\.$/,
    (_, n, max) => `Subtitle ${n}: the text must be 1 to ${max} characters.`,
  ],
  [
    /^Montants suggérés hors limites \((.+)\) : ils doivent être compris entre le minimum et le maximum\.$/,
    (_, amounts) =>
      `Suggested amounts out of range (${amounts}): they must be between the minimum and the maximum.`,
  ],
  [
    /^Le montant minimal est de (.+)\.$/,
    (_, amount) => `The minimum amount is ${amount}.`,
  ],
  [
    /^Le montant maximal est de (.+)\.$/,
    (_, amount) => `The maximum amount is ${amount}.`,
  ],
  [
    /^Trop de codes demandés pour cette adresse\. Réessayez dans (\d+) min\.$/,
    (_, min) =>
      `Too many codes requested for this address. Try again in ${min} min.`,
  ],
  [
    /^Patientez (\d+) s avant de demander un nouvel e-mail\.$/,
    (_, sec) => `Wait ${sec} s before requesting a new email.`,
  ],
  [
    /^Trop d’e-mails demandés pour cette adresse\. Réessayez dans (\d+) min\.$/,
    (_, min) =>
      `Too many emails requested for this address. Try again in ${min} min.`,
  ],
  [
    /^Ce fichier est un peu lourd \(max (\d+) Mo\)\. Essayez une version plus légère\.$/,
    (_, mb) =>
      `This file is a little heavy (max ${mb} MB). Try a lighter version.`,
  ],
  [
    /^Ce format n’est pas pris en charge\. Choisissez (.+)\.$/,
    (_, kind) =>
      `This format isn’t supported. Choose ${MEDIA_KINDS_EN[kind] ?? 'another file'}.`,
  ],
  [
    /^Vous avez demandé plusieurs codes d’affilée\. Patientez (\d+) min, puis réessayez\.$/,
    (_, min) =>
      `You’ve requested several codes in a row. Wait ${min} min, then try again.`,
  ],
  [
    /^Votre (audio|vidéo) dépasse (\d+) minutes?\.$/,
    (_, kind, min) =>
      `Your ${kind === 'audio' ? 'audio' : 'video'} is longer than ${min} minute${min === '1' ? '' : 's'}.`,
  ],
  [
    /^Patientez (\d+) s avant de demander un nouveau code\.$/,
    (_, sec) => `Wait ${sec} s before requesting a new code.`,
  ],
  [
    /^Doucement 🙂 (\d+) commentaires par (\w+) au maximum\. Patientez un peu avant le suivant\.$/,
    (_, max, period) =>
      `Easy there 🙂 ${max} comments per ${PERIODS_EN[period] ?? period} at most. Wait a little before the next one.`,
  ],
  [
    /^(\d+) liens au maximum par commentaire\.$/,
    (_, max) => `${max} links at most per comment.`,
  ],
  [
    /^Vous êtes le seul administrateur de : (.+)\. Nommez d’abord un autre administrateur \(Équipe → Ajouter un membre\), puis réessayez\.$/,
    (_, names) =>
      `You’re the only administrator of: ${names}. First name another administrator (Team → Add a member), then try again.`,
  ],
  [
    /^Ce lien est un lien (.+), pas (.+)\. Vérifiez la plateforme choisie ou collez le bon lien\.$/,
    (_, actual, expected) =>
      `This is a ${actual} link, not ${expected}. Check the chosen platform or paste the right link.`,
  ],
  [
    /^Ce fichier est utilisé par (.+) : retirez-le d'abord\.$/,
    (_, usedBy) =>
      `This file is used by ${usedBy}: remove it from there first.`,
  ],
  [
    /^Vous avez déjà envoyé (\d+) pièces : supprimez-en une avant d'en ajouter\.$/,
    (_, max) =>
      `You’ve already sent ${max} documents: delete one before adding another.`,
  ],
  [
    /^Le fichier de l’épisode (\d+) n’est pas un audio ou une vidéo de votre ministère\.$/,
    (_, n) =>
      `The file for episode ${n} isn’t an audio or video from your ministry.`,
  ],
  [
    /^L’épisode « (.*) » a déjà été envoyé ou supprimé : actualisez la page\.$/,
    (_, title) =>
      `The episode “${title}” has already been sent or deleted: refresh the page.`,
  ],
  [
    /^Ce fichier est déjà l’épisode « (.*) » de la série\.$/,
    (_, title) => `This file is already the episode “${title}” of the series.`,
  ],
  [
    /^Ajoutez le fichier de l’épisode (\d+)\.$/,
    (_, n) => `Add the file for episode ${n}.`,
  ],
  [
    /^Le fichier de l’épisode (\d+) \(« (.*) »\) n’a pas pu être lu : remplacez-le\.$/,
    (_, n, title) =>
      `The file for episode ${n} (“${title}”) couldn’t be read: replace it.`,
  ],
  [
    /^La date de publication de l’épisode (\d+) \(« (.*) »\) est passée : choisissez une nouvelle date\.$/,
    (_, n, title) =>
      `The publication date of episode ${n} (“${title}”) has passed: choose a new date.`,
  ],
  [
    /^(\d+) épisodes au maximum par envoi\.$/,
    (_, max) => `${max} episodes at most per upload.`,
  ],
  [
    /^Le commentaire ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `The comment can’t be longer than ${max} characters.`,
  ],
  [
    /^Votre témoignage est un peu court : (\d+) caractères au minimum\.$/,
    (_, min) => `Your testimony is a little short: at least ${min} characters.`,
  ],
  [
    /^Votre témoignage ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `Your testimony can’t be longer than ${max} characters.`,
  ],
  [
    /^Votre demande ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `Your request can’t be longer than ${max} characters.`,
  ],
  [
    /^Votre présentation ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `Your introduction can’t be longer than ${max} characters.`,
  ],
  [
    /^Vous pourrez envoyer une nouvelle demande le (.+)\.$/,
    (_, date) => `You’ll be able to send a new request on ${date}.`,
  ],
  [
    /^Des intercesseurs prient pour ce sujet\. Si vous le supprimez, ils seront prévenus et vous ne pourrez plus envoyer de demande pendant (\d+) jours\.$/,
    (_, days) =>
      `Intercessors are praying for this request. If you delete it, they will be notified and you won’t be able to send a request for ${days} days.`,
  ],
  [
    /^Votre mot ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `Your note can’t be longer than ${max} characters.`,
  ],
  [
    /^Votre mot de remerciement ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `Your thank-you note can’t be longer than ${max} characters.`,
  ],
  [
    /^La version publique ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `The public version can’t be longer than ${max} characters.`,
  ],
  [
    /^La note ne peut pas dépasser (\d+) caractères\.$/,
    (_, max) => `The note can’t be longer than ${max} characters.`,
  ],
  [
    /^Résumez votre demande en (\d+) caractères pour la publier sur le mur\.$/,
    (_, max) =>
      `Summarize your request in ${max} characters to post it on the wall.`,
  ],
  [/^type : (.+)\.$/, (_, types) => `Document type: ${types}.`],
  [
    /^Choisissez (\d+) raisons au maximum\.$/,
    (_, max) => `Choose ${max} reasons at most.`,
  ],
  [
    /^Code (\S+) introuvable dans le podcast\..*$/,
    (_, code) =>
      `Code ${code} not found in the podcast. Add it to its description at your podcast host, save, then try again (the feed may take a few minutes to update).`,
  ],
  [
    /^Le site ne répond pas \((.*)\)\.$/,
    (_, why) => `The site is not responding (${why}).`,
  ],
  [
    /^Le site a répondu une erreur \(HTTP (\d+)\)\.$/,
    (_, status) => `The site returned an error (HTTP ${status}).`,
  ],
  [/^Fuseau horaire inconnu : (.+)$/, (_, tz) => `Unknown time zone: ${tz}`],
  [
    /^Le fichier de « (.+) » n'a pas pu être traité : remplacez-le ou retirez cet épisode\.$/,
    (_, title) =>
      `The file for “${title}” couldn’t be processed: replace it or remove this episode.`,
  ],
  [
    /^Numéro invalide : (\d+) chiffres attendus pour (.+)\.$/,
    (_, digits, country) =>
      `Invalid number: ${digits} digits expected for ${country}.`,
  ],
];

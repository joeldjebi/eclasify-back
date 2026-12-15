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
  'Merci pour vos témoignages ! Vous en avez partagé plusieurs en peu de temps : réessayez dans un moment.':
    'Thank you for your testimonies! You’ve shared several in a short time: please try again in a moment.',
  'Vous ne pouvez pas signaler votre propre témoignage.':
    'You can’t report your own testimony.',
  'Vous avez réagi à beaucoup de messages en peu de temps. Patientez une minute puis réessayez.':
    'You’ve reacted to many messages in a short time. Wait a minute, then try again.',
  "Une des raisons choisies n'est pas reconnue.":
    'One of the reasons you chose isn’t recognized.',
  'Vous ne pouvez pas vous suivre vous-même.': 'You can’t follow yourself.',

  // ── Erreurs de base de données (prismaErrorToHttp) ──
  'Un des textes est un peu long. Raccourcissez-le puis réessayez.':
    'One of the texts is a little long. Shorten it and try again.',
  'Un élément lié n’est plus disponible. Actualisez la page puis réessayez.':
    'A linked item is no longer available. Refresh the page and try again.',
  'Cet élément n’est plus disponible. Actualisez la page pour voir la dernière version.':
    'This item is no longer available. Refresh the page to see the latest version.',
  'Plusieurs modifications sont arrivées en même temps. Réessayez dans un instant.':
    'Several changes arrived at the same time. Try again in a moment.',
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
    /^Numéro invalide : (\d+) chiffres attendus pour (.+)\.$/,
    (_, digits, country) =>
      `Invalid number: ${digits} digits expected for ${country}.`,
  ],
];

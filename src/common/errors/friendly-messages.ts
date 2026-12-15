import { HttpStatus } from '@nestjs/common';
import { AppLanguage } from '../i18n/language';
import {
  DEFAULT_MESSAGES_EN,
  EN_MESSAGES,
  EN_PATTERNS,
} from './friendly-messages.en';

/**
 * Catalogue des messages montrés aux utilisateurs (app mobile, back-office, console).
 *
 * Règle d'Eclesify : jamais de message technique ni alarmant. Chaque réponse d'erreur
 * porte un message rassurant, avec une piste pour continuer : en français par défaut,
 * en anglais si la requête le demande (voir friendly-messages.en.ts). Le détail
 * technique reste dans les journaux du serveur (identifiant de requête `requestId`).
 */

/** Codes stables, lisibles par les applications (champ `errorCode` des réponses). */
export const ErrorCode = {
  BadRequest: 'BAD_REQUEST',
  ValidationFailed: 'VALIDATION_FAILED',
  Unauthenticated: 'UNAUTHENTICATED',
  SessionExpired: 'SESSION_EXPIRED',
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  Conflict: 'CONFLICT',
  PayloadTooLarge: 'PAYLOAD_TOO_LARGE',
  UnsupportedMedia: 'UNSUPPORTED_MEDIA',
  RateLimited: 'RATE_LIMITED',
  ServerError: 'SERVER_ERROR',
  ServiceUnavailable: 'SERVICE_UNAVAILABLE',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Messages par défaut, selon le statut HTTP. */
export const DEFAULT_MESSAGES: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]:
    'Certaines informations sont à vérifier. Corrigez-les puis réessayez.',
  [HttpStatus.UNAUTHORIZED]: 'Pour continuer, reconnectez-vous en un instant.',
  [HttpStatus.FORBIDDEN]:
    'Cet espace ne vous est pas encore ouvert. Rapprochez-vous de votre responsable si besoin.',
  [HttpStatus.NOT_FOUND]:
    'Ce contenu n’est plus disponible. Découvrez d’autres prédications.',
  [HttpStatus.METHOD_NOT_ALLOWED]:
    'Cette action n’est pas disponible ici. Actualisez la page puis réessayez.',
  [HttpStatus.CONFLICT]:
    'Cet élément existe déjà. Essayez avec un autre nom ou actualisez la page.',
  [HttpStatus.PAYLOAD_TOO_LARGE]:
    'Ce fichier est un peu lourd. Essayez une version plus légère.',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]:
    'Ce format n’est pas pris en charge. Essayez avec un autre fichier.',
  [HttpStatus.UNPROCESSABLE_ENTITY]:
    'Certaines informations sont à vérifier. Corrigez-les puis réessayez.',
  [HttpStatus.TOO_MANY_REQUESTS]:
    'Doucement 🙂 Patientez quelques secondes avant de réessayer.',
  [HttpStatus.INTERNAL_SERVER_ERROR]:
    'Petit contretemps de notre côté. Réessayez dans un instant.',
  [HttpStatus.SERVICE_UNAVAILABLE]:
    'Eclesify fait une courte pause. Réessayez dans un instant.',
};

export function defaultMessage(
  status: number,
  lang: AppLanguage = 'fr',
): string {
  const messages = lang === 'en' ? DEFAULT_MESSAGES_EN : DEFAULT_MESSAGES;
  if (messages[status]) return messages[status];
  return status >= 500
    ? messages[HttpStatus.INTERNAL_SERVER_ERROR]
    : messages[HttpStatus.BAD_REQUEST];
}

const CODES_BY_STATUS: Record<number, ErrorCode> = {
  401: ErrorCode.Unauthenticated,
  403: ErrorCode.Forbidden,
  404: ErrorCode.NotFound,
  409: ErrorCode.Conflict,
  413: ErrorCode.PayloadTooLarge,
  415: ErrorCode.UnsupportedMedia,
  429: ErrorCode.RateLimited,
  503: ErrorCode.ServiceUnavailable,
};

export function defaultErrorCode(status: number): ErrorCode {
  return (
    CODES_BY_STATUS[status] ??
    (status >= 500 ? ErrorCode.ServerError : ErrorCode.BadRequest)
  );
}

const RECONNECT = 'Pour continuer, reconnectez-vous en un instant.';
const CODE_MISMATCH =
  'Ce code ne correspond pas ou a expiré. Vérifiez-le ou demandez-en un nouveau.';

/** Messages métier réécrits dans un ton plus doux (texte d'origine → texte montré). */
const REWRITES: Record<string, string> = {
  // 401 — session et identification
  'Authentification requise.': 'Pour continuer, connectez-vous en un instant.',
  'Jeton invalide ou expiré.': RECONNECT,
  'Session expirée, reconnectez-vous.': RECONNECT,
  'Compte indisponible.': RECONNECT,
  'Code invalide ou expiré.': CODE_MISMATCH,
  'Code SMS invalide ou expiré.': CODE_MISMATCH,
  'E-mail ou mot de passe incorrect.':
    'L’e-mail ou le mot de passe ne correspond pas. Vérifiez-les et réessayez.',
  'Mot de passe incorrect.':
    'Ce mot de passe ne correspond pas. Vérifiez-le et réessayez.',
  'Mot de passe actuel incorrect.':
    'Votre mot de passe actuel ne correspond pas. Vérifiez-le et réessayez.',

  // 403 — accès
  'Ce compte est suspendu.':
    'Votre compte est en pause. Écrivez-nous et nous vous aiderons à le réactiver.',
  'Réservé au Super Admin.': 'Cet espace est réservé à l’équipe Eclesify.',
  "Vous n'avez pas accès à cette organisation.":
    'Cet espace est réservé à l’équipe de ce ministère.',
  "Vous n'avez pas les droits sur cette branche.":
    'Cette action est réservée aux responsables de cette branche.',
  "Vous n'avez pas accès à ce fichier.":
    'Ce fichier est réservé au ministère qui l’a envoyé.',
  "Vous n'avez pas accès à la médiathèque de cette organisation.":
    'Cette médiathèque est réservée à l’équipe de ce ministère.',
  'Lien invalide ou expiré.':
    'Ce lien a expiré. Actualisez la page pour en obtenir un nouveau.',
  'Les commentaires sont désactivés pour cet enseignement.':
    'Les commentaires sont désactivés pour ce message, mais vous pouvez toujours l’écouter et le partager.',
  'Le ministère doit être vérifié par Eclesify avant de publier.':
    'Encore un petit pas : votre ministère doit être vérifié par Eclesify avant de publier. Nous vous prévenons dès que c’est fait.',
  'Un commentaire ne peut être modifié que dans les 15 minutes qui suivent sa publication.':
    'Un commentaire se modifie dans les 15 minutes qui suivent sa publication. Vous pouvez en publier un nouveau.',

  // 404 — contenus
  'Enseignement introuvable.':
    'Ce message n’est plus disponible. Découvrez d’autres prédications.',
  'Commentaire introuvable.': 'Ce commentaire n’est plus disponible.',
  'Prédicateur introuvable.':
    'Ce prédicateur n’est plus disponible. Découvrez d’autres voix inspirantes.',
  'Ministère introuvable.':
    'Ce ministère n’est plus disponible. Découvrez d’autres communautés.',
  'Organisation introuvable.':
    'Ce ministère n’est plus disponible. Découvrez d’autres communautés.',
  'Série introuvable.':
    'Cette série n’est plus disponible. Découvrez d’autres enseignements.',
  'Thème introuvable.':
    'Ce thème n’est plus disponible. Explorez les autres thèmes.',
  'Lien de partage introuvable.':
    'Ce lien de partage n’est plus actif. Retrouvez le message directement dans l’app.',
  'Branche introuvable.': 'Cette branche n’est plus disponible.',
  'Membre introuvable.': 'Cette personne ne fait plus partie de l’équipe.',
  'Pièce introuvable.': 'Ce document n’est plus disponible.',
  'Utilisateur introuvable.': 'Ce compte n’est plus disponible.',
  'Sélection introuvable.': 'Cette sélection n’est plus disponible.',
  'Pays indisponible.':
    'Eclesify n’est pas encore disponible dans ce pays. Nous y travaillons !',

  // 409 — doublons
  'Un compte existe déjà avec cet e-mail.':
    'Bonne nouvelle : vous avez déjà un compte avec cet e-mail. Connectez-vous simplement.',
  'Cette adresse e-mail est déjà utilisée.':
    'Cette adresse e-mail est déjà associée à un compte. Essayez-en une autre.',
  'Ce numéro est déjà utilisé par un autre compte.':
    'Ce numéro est déjà associé à un autre compte. Essayez-en un autre.',
  'Vous venez déjà de publier ce commentaire.':
    'C’est noté : ce commentaire est déjà publié.',
  'Cette adresse est déjà prise.':
    'Cette adresse est déjà utilisée. Essayez une variante.',

  // 400 — fichiers
  'Fichier manquant.': 'Ajoutez un fichier pour continuer.',
  'Type de fichier non pris en charge.':
    'Ce type de fichier n’est pas pris en charge. Essayez un autre format.',
  'Le contenu du fichier ne correspond pas à son type.':
    'Ce fichier semble endommagé ou mal nommé. Essayez avec un autre fichier.',
  'Image illisible ou corrompue.':
    'Cette image n’a pas pu être lue. Essayez avec une autre photo.',
  'Fichier audio ou vidéo invalide.':
    'Ce fichier audio ou vidéo n’est pas utilisable. Choisissez-en un autre dans la médiathèque.',
  'Image de couverture invalide.':
    'Cette image de couverture n’est pas utilisable. Choisissez-en une autre.',
  "L'image de couverture n'est pas prête.":
    'L’image de couverture se prépare encore. Réessayez dans quelques secondes.',
  'Trop de tentatives. Patientez un moment puis réessayez.':
    DEFAULT_MESSAGES[HttpStatus.TOO_MANY_REQUESTS],
};

const MEDIA_KINDS: Record<string, string> = {
  AUDIO: 'un audio (MP3, M4A, AAC, WAV)',
  VIDEO: 'une vidéo (MP4, MOV, WebM)',
  DOCUMENT: 'un PDF ou une photo (JPEG, PNG)',
  IMAGE: 'une image (JPEG, PNG, WebP)',
};

/** Réécritures par motif (messages qui contiennent une valeur variable). */
const PATTERNS: Array<[RegExp, (...m: string[]) => string]> = [
  [
    /^(?:Fichier|Image|Photo) trop lourde? : (\d+) Mo maximum\.$/,
    (_, mb) =>
      `Ce fichier est un peu lourd (max ${mb} Mo). Essayez une version plus légère.`,
  ],
  [
    /^Format non accepté pour (\w+) : .*$/,
    (_, kind) =>
      `Ce format n’est pas pris en charge. Choisissez ${MEDIA_KINDS[kind] ?? 'un autre fichier'}.`,
  ],
  [
    /^Trop de codes demandés pour ce numéro\. Réessayez dans (\d+) min\.$/,
    (_, min) =>
      `Vous avez demandé plusieurs codes d’affilée. Patientez ${min} min, puis réessayez.`,
  ],
  [
    /^Trop de commentaires : (\d+) par (.+) au maximum\. Réessayez plus tard\.$/,
    (_, max, label) =>
      `Doucement 🙂 ${max} commentaires par ${label} au maximum. Patientez un peu avant le suivant.`,
  ],
];

/** Mots qui trahissent un message technique (anglais, base de données, pile d'appels). */
const TECHNICAL =
  /\b(the|is|are|not|must|should|cannot|failed|expected|error|exception|unexpected|resource|found|unauthorized|forbidden|request|entity|large|internal|server|validation|json|property|token|too|many|file|missing|denied|timeout|prisma|sql|null|undefined|stack)\b|\bat .+:\d+:\d+|Error:|Exception/i;

/** Vrai si le message n'est pas destiné à un utilisateur (anglais, technique). */
export function looksTechnical(message: string): boolean {
  const ascii = /^[\x20-\x7E]*$/.test(message);
  if (ascii && TECHNICAL.test(message)) return true;
  return /Exception|Prisma|ECONN|ETIMEDOUT|SQL|Error:/.test(message);
}

/**
 * Message à montrer pour un statut et un message d'origine (peut être vide), dans la
 * langue demandée. Les messages métier français sont conservés, adoucis s'ils figurent
 * au catalogue ; en anglais, ils sont traduits (friendly-messages.en.ts), ou remplacés
 * par le message par défaut du statut s'ils ne sont pas encore traduits.
 */
export function friendlyMessage(
  status: number,
  raw?: string | null,
  lang: AppLanguage = 'fr',
): string {
  const french = friendlyFrench(status, raw);
  return lang === 'en' ? toEnglish(status, french) : french;
}

/** Message français montré → anglais (repli : message par défaut du statut). */
export function toEnglish(status: number, french: string): string {
  if (EN_MESSAGES[french]) return EN_MESSAGES[french];
  const fallback = Object.entries(DEFAULT_MESSAGES).find(
    ([, message]) => message === french,
  );
  if (fallback) return defaultMessage(Number(fallback[0]), 'en');
  for (const [re, build] of EN_PATTERNS) {
    const m = re.exec(french);
    if (m) return build(...m);
  }
  return defaultMessage(status, 'en');
}

/** Vrai si le message français a une traduction anglaise dédiée. */
export function hasEnglish(french: string): boolean {
  return (
    Boolean(EN_MESSAGES[french]) ||
    Object.values(DEFAULT_MESSAGES).includes(french) ||
    EN_PATTERNS.some(([re]) => re.test(french))
  );
}

function friendlyFrench(status: number, raw?: string | null): string {
  if (status >= 500) return defaultMessage(status);
  const message = (raw ?? '').trim();
  if (!message || looksTechnical(message)) return defaultMessage(status);
  if (REWRITES[message]) return REWRITES[message];
  for (const [re, build] of PATTERNS) {
    const m = re.exec(message);
    if (m) return build(...m);
  }
  // Noms de rôles techniques remplacés par des mots simples
  return message.replace(/\bORG_ADMIN\b/g, 'administrateur');
}

/** Codes Prisma connus → statut HTTP et message. */
export function prismaErrorToHttp(code: string): [number, string] | null {
  switch (code) {
    case 'P2002':
      return [HttpStatus.CONFLICT, DEFAULT_MESSAGES[HttpStatus.CONFLICT]];
    case 'P2000':
      return [
        HttpStatus.BAD_REQUEST,
        'Un des textes est un peu long. Raccourcissez-le puis réessayez.',
      ];
    case 'P2003':
      return [
        HttpStatus.BAD_REQUEST,
        'Un élément lié n’est plus disponible. Actualisez la page puis réessayez.',
      ];
    case 'P2001':
    case 'P2015':
    case 'P2018':
    case 'P2025':
      return [
        HttpStatus.NOT_FOUND,
        'Cet élément n’est plus disponible. Actualisez la page pour voir la dernière version.',
      ];
    case 'P2034':
      return [
        HttpStatus.CONFLICT,
        'Plusieurs modifications sont arrivées en même temps. Réessayez dans un instant.',
      ];
    default:
      return null;
  }
}

import { BadRequestException, ValidationError } from '@nestjs/common';
import { ErrorCode } from './friendly-messages';

/** Libellé français d'un champ : avec article, et genre (accords « long » / « longue »). */
interface Label {
  text: string;
  feminine?: boolean;
}

const m = (text: string): Label => ({ text });
const f = (text: string): Label => ({ text, feminine: true });

/** Noms des champs des DTO → libellés montrés aux utilisateurs. */
const FIELD_LABELS: Record<string, Label> = {
  title: m('le titre'),
  description: f('la description'),
  name: m('le nom'),
  firstName: m('le prénom'),
  lastName: m('le nom'),
  email: f('l’adresse e-mail'),
  phone: m('le numéro de téléphone'),
  newPhone: m('le nouveau numéro'),
  phoneCode: m('l’indicatif'),
  phoneLength: m('le nombre de chiffres du numéro'),
  password: m('le mot de passe'),
  newPassword: m('le nouveau mot de passe'),
  currentPassword: m('le mot de passe actuel'),
  code: m('le code'),
  body: m('le commentaire'),
  reason: m('le motif'),
  note: f('la note'),
  message: m('le message'),
  city: f('la ville'),
  address: f('l’adresse'),
  bio: f('la présentation'),
  slug: f('l’adresse web'),
  acronym: m('le sigle'),
  country: m('le pays'),
  countryCode: m('le pays'),
  preacherTitle: m('le titre du prédicateur'),
  mainBranchName: m('le nom de l’église mère'),
  role: m('le rôle'),
  status: m('le statut'),
  type: m('le type'),
  kind: m('le type'),
  theme: m('le thème'),
  themeId: m('le thème'),
  themeIds: m('les thèmes'),
  seriesId: f('la série'),
  branchId: f('la branche'),
  parentId: f('la branche parente'),
  organizationId: m('le ministère'),
  preacherId: m('le prédicateur'),
  teachingId: m('le message'),
  teachingIds: m('les messages'),
  mediaId: m('le fichier'),
  coverId: f('l’image de couverture'),
  logoMediaId: m('le logo'),
  bibleReferences: f('les références bibliques'),
  scheduledAt: f('la date de publication'),
  activeFrom: f('la date de début'),
  activeTo: f('la date de fin'),
  from: f('la date de début'),
  to: f('la date de fin'),
  episodeNumber: m('le numéro d’épisode'),
  position: f('la position'),
  sortOrder: m('l’ordre'),
  amount: m('le montant'),
  minAmount: m('le montant minimum'),
  maxAmount: m('le montant maximum'),
  suggestedAmounts: m('les montants suggérés'),
  currencyCode: f('la devise'),
  currencySymbol: m('le symbole de la devise'),
  currencyDecimals: m('le nombre de décimales'),
  feeRate: m('le taux de frais'),
  commissionRate: m('le taux de commission'),
  timezone: m('le fuseau horaire'),
  defaultLocale: f('la langue'),
  iconKey: f('l’icône'),
  search: f('la recherche'),
  page: f('la page'),
  limit: m('le nombre d’éléments'),
  sort: m('le tri'),
  order: m('l’ordre de tri'),
  days: f('la période'),
  value: f('la valeur'),
  channel: m('le canal'),
  deviceId: m('l’identifiant de l’appareil'),
  seed: m('l’ordre aléatoire'),
  action: f('l’action'),
  entityType: m('le type d’élément'),
  entityId: m('l’élément'),
  positionSec: f('la position de lecture'),
  durationSec: f('la durée'),
  secondsListened: f('la durée d’écoute'),
  refreshToken: f('la session'),
};

/** Message « champ obligatoire » adapté à certains champs. */
const REQUIRED_HINTS: Record<string, string> = {
  title: 'Ajoutez un titre pour que les fidèles trouvent votre message.',
  name: 'Ajoutez un nom pour continuer.',
  body: 'Écrivez quelques mots avant de publier.',
  email: 'Ajoutez votre adresse e-mail pour continuer.',
  password: 'Saisissez votre mot de passe pour continuer.',
  phone: 'Saisissez votre numéro de téléphone pour continuer.',
  code: 'Saisissez le code reçu pour continuer.',
};

function labelOf(property: string): Label {
  return FIELD_LABELS[property] ?? m('cette information');
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Dernier nombre d'un message par défaut de class-validator (« … than 200 characters »). */
function numberIn(message: string | undefined): string | undefined {
  const all = message?.match(/-?\d+(?:\.\d+)?/g);
  return all?.[all.length - 1];
}

/** Vrai pour les messages par défaut (anglais) de class-validator. */
function isDefaultMessage(message: string): boolean {
  return /\b(must|should|has to|conform to|is not|are not)\b/.test(message);
}

/** Phrase française pour une contrainte non respectée. */
export function constraintSentence(
  property: string,
  constraint: string,
  original?: string,
): string {
  // Message personnalisé du DTO (déjà en français) : on remplace seulement le nom technique
  if (original && !isDefaultMessage(original)) {
    const prefix = new RegExp(`^${property}\\s*:\\s*`);
    if (prefix.test(original)) {
      return `${cap(labelOf(property).text)} : ${original.replace(prefix, '')}`;
    }
    return original;
  }

  const label = labelOf(property);
  const L = label.text;
  const e = label.feminine ? 'e' : '';
  const n = numberIn(original);

  switch (constraint) {
    case 'whitelistValidation':
      return 'Une information inattendue a été envoyée. Actualisez la page puis réessayez.';
    case 'isNotEmpty':
    case 'isDefined':
    case 'arrayNotEmpty':
      return REQUIRED_HINTS[property] ?? `Ajoutez ${L} pour continuer.`;
    case 'maxLength':
      return `${cap(L)} est un peu ${label.feminine ? 'longue' : 'long'} (${n} caractères maximum).`;
    case 'minLength':
      return `${cap(L)} est un peu court${e} (${n} caractères minimum).`;
    case 'isLength':
      return `${cap(L)} n’a pas la bonne longueur.`;
    case 'isEmail':
      return 'Cette adresse e-mail semble incomplète. Vérifiez-la.';
    case 'isEnum':
    case 'isIn':
      return `Choisissez ${L} parmi les options proposées.`;
    case 'min':
      return `${cap(L)} doit être d’au moins ${n}.`;
    case 'max':
      return `${cap(L)} ne peut pas dépasser ${n}.`;
    case 'arrayMaxSize':
      return `${cap(L)} : ${n} au maximum.`;
    case 'arrayMinSize':
      return `${cap(L)} : ajoutez-en au moins ${n}.`;
    case 'isPhoneNumber':
      return 'Ce numéro de téléphone semble incomplet. Vérifiez-le.';
    case 'isDateString':
    case 'isISO8601':
    case 'isDate':
      return `${cap(L)} n’est pas une date reconnue. Vérifiez-la.`;
    case 'isUrl':
      return `${cap(L)} doit être un lien web complet (https://…).`;
    case 'isUUID':
    case 'isMongoId':
      return `${cap(L)} n’est plus disponible. Actualisez la page puis réessayez.`;
    default:
      return `Vérifiez ${L} : la valeur saisie n’est pas reconnue.`;
  }
}

/** Parcourt les erreurs (et leurs enfants) : champ → première phrase. */
function collect(
  errors: ValidationError[],
  out: Map<string, string>,
  parent = '',
): void {
  for (const error of errors) {
    const path = parent ? `${parent}.${error.property}` : error.property;
    const constraints = error.constraints ?? {};
    const [key] = Object.keys(constraints);
    if (key && !out.has(path)) {
      out.set(path, constraintSentence(error.property, key, constraints[key]));
    }
    if (error.children?.length) collect(error.children, out, path);
  }
}

/** Phrases françaises pour une liste d'erreurs de validation (une par champ). */
export function friendlyValidation(errors: ValidationError[]): {
  message: string;
  fields: Record<string, string>;
} {
  const fields = new Map<string, string>();
  collect(errors, fields);
  const sentences = [...new Set(fields.values())];
  return {
    message:
      sentences.slice(0, 3).join(' ') ||
      'Certaines informations sont à vérifier. Corrigez-les puis réessayez.',
    fields: Object.fromEntries(fields),
  };
}

/** `exceptionFactory` du ValidationPipe global : 400 avec phrases françaises. */
export function validationExceptionFactory(errors: ValidationError[]) {
  const { message, fields } = friendlyValidation(errors);
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    errorCode: ErrorCode.ValidationFailed,
    message,
    fields,
  });
}

import { BadRequestException, ValidationError } from '@nestjs/common';
import { AppLanguage } from '../i18n/language';
import { ErrorCode, hasEnglish, toEnglish } from './friendly-messages';

/** Libellé français d'un champ : avec article, et genre (accords « long » / « longue »). */
interface Label {
  text: string;
  feminine?: boolean;
}

const m = (text: string): Label => ({ text });
const f = (text: string): Label => ({ text, feminine: true });

/** Noms des champs des DTO → libellés montrés aux utilisateurs. */
export const FIELD_LABELS: Record<string, Label> = {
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
  seriesIds: m('les séries'),
  variantId: f('la variante'),
  variants: m('les variantes'),
  quantity: f('la quantité'),
  price: m('le prix'),
  images: m('les photos'),
  maxPerOrder: f('la quantité maximale par commande'),
  delta: m('l’ajustement'),
  mediaId: m('le fichier'),
  coverId: f('l’image de couverture'),
  logoMediaId: m('le logo'),
  logoUrl: m('le lien du logo'),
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
  seedServiceFeeRate: m('le taux de frais de service des dons'),
  shopServiceFeeRate: m('le taux de frais de service de la boutique'),
  ticketServiceFeeRate: m('le taux de frais de service des billets'),
  offeringServiceFeeRate: m('le taux de frais de service des offrandes'),
  cardOfferingServiceFeeRate: m(
    'le taux de frais de service carte des offrandes',
  ),
  withdrawalFeeRate: m('le taux de frais de retrait'),
  providerFeeRate: m('le taux FineoPay estimé'),
  providerFeesPaidBy: m('le choix de qui paie les frais FineoPay'),
  seedFeeBearer: m('le choix de qui paie les frais des dons'),
  shopFeeBearer: m('le choix de qui paie les frais de la boutique'),
  ticketFeeBearer: m('le choix de qui paie les frais des billets'),
  minWithdrawalAmount: m('le montant minimum de retrait'),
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
  language: f('la langue du message'),
  locale: f('la langue'),
  token: m('le jeton de notification'),
  appVersion: f('la version de l’app'),
  campaignId: f('la notification'),
  enabled: m('le choix'),
  nameEn: m('le nom en anglais'),
  labelEn: m('le libellé en anglais'),
  shortLabelEn: m('le libellé court en anglais'),
};

/** Libellés anglais des champs (même clés) ; « this field » par défaut. */
export const FIELD_LABELS_EN: Record<string, string> = {
  title: 'the title',
  description: 'the description',
  name: 'the name',
  firstName: 'the first name',
  lastName: 'the last name',
  email: 'the email address',
  phone: 'the phone number',
  newPhone: 'the new number',
  phoneCode: 'the dialing code',
  phoneLength: 'the number of digits',
  password: 'the password',
  newPassword: 'the new password',
  currentPassword: 'the current password',
  code: 'the code',
  body: 'the comment',
  reason: 'the reason',
  reasons: 'the reasons',
  note: 'the note',
  message: 'the message',
  city: 'the city',
  address: 'the address',
  bio: 'the bio',
  slug: 'the web address',
  country: 'the country',
  countryCode: 'the country',
  preacherTitle: 'the preacher title',
  theme: 'the topic',
  themeId: 'the topic',
  themeIds: 'the topics',
  seriesId: 'the series',
  organizationId: 'the ministry',
  preacherId: 'the preacher',
  teachingId: 'the message',
  mediaId: 'the file',
  search: 'the search',
  page: 'the page',
  limit: 'the number of items',
  sort: 'the sort order',
  order: 'the sort order',
  days: 'the period',
  value: 'the value',
  channel: 'the channel',
  deviceId: 'the device identifier',
  seed: 'the shuffle order',
  positionSec: 'the playback position',
  durationSec: 'the duration',
  secondsListened: 'the listening time',
  refreshToken: 'the session',
  language: 'the message language',
  locale: 'the language',
  token: 'the notification token',
  appVersion: 'the app version',
  campaignId: 'the notification',
  enabled: 'the choice',
  nameEn: 'the English name',
  labelEn: 'the English label',
  shortLabelEn: 'the English short label',
  acronym: 'the acronym',
  mainBranchName: 'the main church name',
  role: 'the role',
  status: 'the status',
  type: 'the type',
  kind: 'the type',
  branchId: 'the branch',
  parentId: 'the parent branch',
  teachingIds: 'the messages',
  seriesIds: 'the series',
  variantId: 'the variant',
  variants: 'the variants',
  quantity: 'the quantity',
  price: 'the price',
  images: 'the photos',
  maxPerOrder: 'the maximum quantity per order',
  delta: 'the adjustment',
  coverId: 'the cover image',
  logoMediaId: 'the logo',
  logoUrl: 'the logo link',
  bibleReferences: 'the Bible references',
  scheduledAt: 'the publication date',
  activeFrom: 'the start date',
  activeTo: 'the end date',
  from: 'the start date',
  to: 'the end date',
  episodeNumber: 'the episode number',
  episodes: 'the episodes',
  position: 'the position',
  sortOrder: 'the order',
  amount: 'the amount',
  minAmount: 'the minimum amount',
  maxAmount: 'the maximum amount',
  suggestedAmounts: 'the suggested amounts',
  currencyCode: 'the currency',
  currencySymbol: 'the currency symbol',
  currencyDecimals: 'the number of decimals',
  feeRate: 'the fee rate',
  commissionRate: 'the commission rate',
  seedServiceFeeRate: 'the donation service fee rate',
  shopServiceFeeRate: 'the shop service fee rate',
  ticketServiceFeeRate: 'the ticket service fee rate',
  offeringServiceFeeRate: 'the offering service fee rate',
  cardOfferingServiceFeeRate: 'the card offering service fee rate',
  withdrawalFeeRate: 'the withdrawal fee rate',
  providerFeeRate: 'the estimated FineoPay rate',
  providerFeesPaidBy: 'who pays the FineoPay fees',
  seedFeeBearer: 'who pays the donation fees',
  shopFeeBearer: 'who pays the shop fees',
  ticketFeeBearer: 'who pays the ticket fees',
  minWithdrawalAmount: 'the minimum withdrawal amount',
  timezone: 'the time zone',
  defaultLocale: 'the language',
  iconKey: 'the icon',
  action: 'the action',
  entityType: 'the item type',
  entityId: 'the item',
  preachedOn: 'the message date',
  platform: 'the platform',
  url: 'the link',
  testimony: 'the testimony',
  startDate: 'the start date',
  time: 'the time',
  rhythm: 'the publishing rhythm',
  financialMode: 'the financial mode',
  youtubeChannelUrl: 'the YouTube channel link',
  facebookPageUrl: 'the Facebook page link',
  tiktokUsername: 'the TikTok username',
  commentsEnabled: 'the comments setting',
  requireContentApproval: 'the approval setting',
  subtitlesAutoPublish: 'the subtitles setting',
  cues: 'the subtitles',
  reviewStatus: 'the review status',
  hidden: 'the visibility',
  mode: 'the mode',
  format: 'the format',
};

const REQUIRED_HINTS_EN: Record<string, string> = {
  title: 'Add a title so people can find your message.',
  name: 'Add a name to continue.',
  body: 'Write a few words before posting.',
  email: 'Add your email address to continue.',
  password: 'Enter your password to continue.',
  phone: 'Enter your phone number to continue.',
  code: 'Enter the code you received to continue.',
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

/** Phrase (française par défaut) pour une contrainte non respectée. */
export function constraintSentence(
  property: string,
  constraint: string,
  original?: string,
  lang: AppLanguage = 'fr',
): string {
  if (lang === 'en') return englishSentence(property, constraint, original);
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

/** Phrase anglaise pour une contrainte non respectée. */
function englishSentence(
  property: string,
  constraint: string,
  original?: string,
): string {
  // Message personnalisé du DTO (français) : sa traduction du catalogue, s'il y en a une
  if (original && !isDefaultMessage(original) && hasEnglish(original)) {
    return toEnglish(400, original);
  }
  const label = FIELD_LABELS_EN[property] ?? 'this field';
  const n = original && isDefaultMessage(original) ? numberIn(original) : '';
  switch (constraint) {
    case 'whitelistValidation':
      return 'Some unexpected information was sent. Refresh the page and try again.';
    case 'isNotEmpty':
    case 'isDefined':
    case 'arrayNotEmpty':
      return REQUIRED_HINTS_EN[property] ?? `Add ${label} to continue.`;
    case 'maxLength':
      return n
        ? `${cap(label)} is a little long (${n} characters max).`
        : `${cap(label)} is a little long.`;
    case 'minLength':
      return n
        ? `${cap(label)} is a little short (${n} characters min).`
        : `${cap(label)} is a little short.`;
    case 'isLength':
      return `${cap(label)} doesn’t have the right length.`;
    case 'isEmail':
      return 'This email address looks incomplete. Please check it.';
    case 'isEnum':
    case 'isIn':
      return `Choose ${label} from the options provided.`;
    case 'min':
      return n
        ? `${cap(label)} must be at least ${n}.`
        : `${cap(label)} is too small.`;
    case 'max':
      return n
        ? `${cap(label)} can’t be more than ${n}.`
        : `${cap(label)} is too large.`;
    case 'arrayMaxSize':
      return n ? `${cap(label)}: ${n} at most.` : `${cap(label)}: too many.`;
    case 'arrayMinSize':
      return n
        ? `${cap(label)}: add at least ${n}.`
        : `${cap(label)}: add more.`;
    case 'isPhoneNumber':
      return 'This phone number looks incomplete. Please check it.';
    case 'isDateString':
    case 'isISO8601':
    case 'isDate':
      return `${cap(label)} isn’t a recognized date. Please check it.`;
    case 'isUrl':
      return `${cap(label)} must be a full web link (https://…).`;
    case 'isUUID':
    case 'isMongoId':
      return `${cap(label)} is no longer available. Refresh the page and try again.`;
    default:
      return `Please check ${label}: the value isn’t recognized.`;
  }
}

/** Parcourt les erreurs (et leurs enfants) : champ → première phrase. */
function collect(
  errors: ValidationError[],
  out: Map<string, string>,
  lang: AppLanguage,
  parent = '',
): void {
  for (const error of errors) {
    const path = parent ? `${parent}.${error.property}` : error.property;
    const constraints = error.constraints ?? {};
    const [key] = Object.keys(constraints);
    if (key && !out.has(path)) {
      out.set(
        path,
        constraintSentence(error.property, key, constraints[key], lang),
      );
    }
    if (error.children?.length) collect(error.children, out, lang, path);
  }
}

/** Phrases (françaises par défaut) pour une liste d'erreurs de validation (une par champ). */
export function friendlyValidation(
  errors: ValidationError[],
  lang: AppLanguage = 'fr',
): {
  message: string;
  fields: Record<string, string>;
} {
  const fields = new Map<string, string>();
  collect(errors, fields, lang);
  const sentences = [...new Set(fields.values())];
  return {
    message:
      sentences.slice(0, 3).join(' ') ||
      (lang === 'en'
        ? 'Some details need checking. Please correct them and try again.'
        : 'Certaines informations sont à vérifier. Corrigez-les puis réessayez.'),
    fields: Object.fromEntries(fields),
  };
}

/**
 * Erreur de validation : le corps est en français ; les erreurs d'origine sont gardées
 * pour que le filtre d'exceptions réécrive les phrases dans la langue de la requête.
 */
export class FriendlyValidationException extends BadRequestException {
  constructor(readonly validationErrors: ValidationError[]) {
    const { message, fields } = friendlyValidation(validationErrors);
    super({
      statusCode: 400,
      error: 'Bad Request',
      errorCode: ErrorCode.ValidationFailed,
      message,
      fields,
    });
  }
}

/** `exceptionFactory` du ValidationPipe global : 400 avec des phrases lisibles. */
export function validationExceptionFactory(errors: ValidationError[]) {
  return new FriendlyValidationException(errors);
}

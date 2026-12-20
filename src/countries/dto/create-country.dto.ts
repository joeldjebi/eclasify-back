import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  Min,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PaymentProvider,
  ProviderFeesPaidBy,
} from '../../generated/prisma/client';
import { MAX_SERVICE_FEE_RATE } from '../../payments/service-fee';

export class HelpLineDto {
  /** Nom du service, ex : « Ligne d'écoute » */
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  label!: string;

  /** Nom anglais (facultatif) */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  labelEn?: string;

  /** Numéro à appeler */
  @Matches(/^[+\d\s().-]{3,20}$/)
  phone!: string;
}

export class CreateCountryDto {
  /** Code ISO à 2 lettres, ex : CI */
  @Matches(/^[A-Z]{2}$/)
  iso2!: string;

  /** Code ISO à 3 lettres, ex : CIV */
  @Matches(/^[A-Z]{3}$/)
  iso3!: string;

  @IsString()
  @MinLength(2)
  name!: string;

  /** Nom anglais, ex : Ivory Coast ; vide ou null : le nom français est utilisé */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(80)
  nameEn?: string | null;

  /** Indicatif téléphonique, ex : +225 */
  @Matches(/^\+\d{1,4}$/)
  phoneCode!: string;

  /** Nombre de chiffres du numéro national, ex : 10 */
  @IsInt()
  @Min(4)
  @Max(15)
  phoneLength!: number;

  /** Code devise ISO 4217, ex : XOF */
  @Matches(/^[A-Z]{3}$/)
  currencyCode!: string;

  /** Symbole affiché, ex : FCFA */
  @IsString()
  @MinLength(1)
  currencySymbol!: string;

  @IsInt()
  @Min(0)
  @Max(3)
  currencyDecimals!: number;

  /** Fuseau horaire IANA, ex : Africa/Abidjan */
  @IsString()
  timezone!: string;

  /** Langue par défaut, ex : fr */
  @Matches(/^[a-z]{2}(-[A-Z]{2})?$/)
  defaultLocale!: string;

  @IsOptional()
  @IsString()
  flag?: string;

  /** Montants proposés pour une semence */
  @IsArray()
  @ArrayMaxSize(8)
  @IsNumber({}, { each: true })
  @IsPositive({ each: true })
  @Type(() => Number)
  suggestedAmounts!: number[];

  @IsNumber()
  @IsPositive()
  minAmount!: number;

  @IsNumber()
  @IsPositive()
  maxAmount!: number;

  /**
   * OBSOLÈTE : ancienne commission, plus utilisée pour calculer un paiement (remplacée par les frais
   * de service). Acceptée pour compatibilité, sans effet.
   */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  commissionRate?: number;

  /** Frais de service des semences, en % du prix (0 à 50, 2 décimales) ; 5 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  seedServiceFeeRate?: number;

  /** Frais de service de la boutique, en % du prix (0 à 50) ; 7 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  shopServiceFeeRate?: number;

  /** Frais de service des billets, en % du prix (0 à 50) ; 10 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  ticketServiceFeeRate?: number;

  /** Frais de service « carte » des semences (FineoPay PSP), en % du prix (0 à 50) ; 5 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  cardSeedServiceFeeRate?: number;

  /** Frais de service « carte » de la boutique (FineoPay PSP), en % du prix (0 à 50) ; 7 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  cardShopServiceFeeRate?: number;

  /** Frais de service « carte » des billets (FineoPay PSP), en % du prix (0 à 50) ; 10 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  cardTicketServiceFeeRate?: number;

  /** Frais de service des offrandes aux intercesseurs, en % du montant (0 à 50), payés par le fidèle ; 5 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  offeringServiceFeeRate?: number;

  /** Frais de service « carte » des offrandes (FineoPay PSP), en % du montant (0 à 50) ; 5 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  cardOfferingServiceFeeRate?: number;

  /**
   * Agrégateur de paiement actif dans le pays : FINEOPAY_LINK (par défaut) ou FINEOPAY_PSP.
   * S'applique aux NOUVEAUX paiements ; un paiement en cours se termine avec son agrégateur.
   * FINEOPAY_PSP est refusé tant que la clé PSP n'est pas configurée sur le serveur.
   */
  @IsOptional()
  @IsEnum(PaymentProvider)
  paymentProvider?: PaymentProvider;

  /** Frais de retrait, en % du montant retiré (0 à 50) ; 0 par défaut */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  withdrawalFeeRate?: number;

  /**
   * Qui paie les frais FineoPay : PAYER (le fidèle, sur la page FineoPay : compte actuel, aucun frais
   * de service Eclesify) ou PLATFORM (Eclesify : les frais de service s'ajoutent au prix) ; PAYER par défaut
   */
  @IsOptional()
  @IsEnum(ProviderFeesPaidBy)
  providerFeesPaidBy?: ProviderFeesPaidBy;

  /** Taux FineoPay estimé, en % (0 à 50), pour le suivi seulement ; null = inconnu */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_SERVICE_FEE_RATE)
  providerFeeRate?: number | null;

  /** Montant minimum d'un retrait (devise du pays) ; null = aucun minimum */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(0)
  minWithdrawalAmount?: number | null;

  /**
   * Numéros d'aide affichés en cas de détresse (facultatif). Aucun numéro n'est fourni par défaut :
   * le Super Admin saisit ceux qu'il a vérifiés pour le pays.
   */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => HelpLineDto)
  helpLines?: HelpLineDto[] | null;

  /** Intercesseurs actifs au maximum par demande de prière (1 à 100) ; 10 par défaut */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  intercessorsPerRequestMax?: number;

  /** Engagements actifs au maximum par intercesseur (1 à 100) ; 15 par défaut */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  requestsPerIntercessorMax?: number;

  /**
   * Jours sans nouvelle demande de prière après la suppression d'un sujet porté par des
   * intercesseurs (0 à 90, 0 = désactivé) ; 7 par défaut
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  prayerDeleteCooldownDays?: number;

  /**
   * Témoignages d'exaucement publics publiés tout de suite s'ils passent les filtres (liens,
   * téléphone, e-mail, mots blessants) ; false = validation du Super Admin. true par défaut
   */
  @IsOptional()
  @IsBoolean()
  testimonyAutoPublish?: boolean;

  /** Publications du mur sans église publiées tout de suite (mêmes filtres) ; true par défaut */
  @IsOptional()
  @IsBoolean()
  wallAutoPublish?: boolean;

  /**
   * Serviteurs de Dieu : durée maximale d'un audio envoyé depuis l'app, en minutes (1 à 240) ;
   * 90 par défaut. Le pays est celui de leur profil.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(240)
  servantAudioMaxMinutes?: number;

  /** Serviteurs de Dieu : durée maximale d'une vidéo, en minutes (1 à 120) ; 30 par défaut */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(120)
  servantVideoMaxMinutes?: number;

  /** Pays ouvert aux inscriptions et paiements */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { QueryBoolean } from '../../common/dto/sort-query';
import { PaymentStatus, PaymentType } from '../../generated/prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Types de paiement affichés dans les transactions (dons de campagne et abonnements : pas encore ouverts). */
export const TRANSACTION_TYPES = [
  PaymentType.SEED,
  PaymentType.PURCHASE,
  PaymentType.TICKET,
  PaymentType.INTERCESSOR_OFFERING,
] as const;

/** Bilan financier : période [from, to] (jours inclus, AAAA-MM-JJ), mois en cours par défaut. */
export class AdminFinanceReportQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  /** Compare avec la période précédente de même durée. */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  compare?: boolean;

  /** Une seule devise (code ISO 4217, ex : XOF). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(3, 3)
  currency?: string;
}

export const TRANSACTION_SORTS = [
  'createdAt',
  'amount',
  'total',
  'status',
  'type',
  'organization',
] as const;

/** Filtres communs à la liste, aux statistiques et au graphique des transactions. */
export class AdminTransactionFiltersDto {
  @IsOptional()
  @IsEnum(PaymentType)
  type?: PaymentType;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Code ISO du pays */
  @IsOptional()
  @Length(2, 2)
  country?: string;

  /** Code du moyen de paiement (ex : ORANGE_MONEY) */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  method?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  /** Recherche : référence, reçu, n° de commande, payeur, téléphone */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class AdminTransactionListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PaymentType)
  type?: PaymentType;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  method?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(TRANSACTION_SORTS)
  sort?: (typeof TRANSACTION_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

/** Statistiques : mêmes filtres que la liste (sauf le statut), regroupement du graphique. */
export class AdminTransactionStatsQueryDto extends AdminTransactionFiltersDto {
  /** Pas du graphique ; automatique selon la durée de la période si absent. */
  @IsOptional()
  @IsIn(['day', 'week', 'month'])
  bucket?: 'day' | 'week' | 'month';
}

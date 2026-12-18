import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { WithdrawalStatus } from '../../generated/prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const ADMIN_WITHDRAWAL_SORTS = [
  'createdAt',
  'amount',
  'status',
  'organization',
] as const;

export class AdminWithdrawalListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(WithdrawalStatus)
  status?: WithdrawalStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Code ISO du pays du ministère */
  @IsOptional()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  /** Type de bénéficiaire : ministère (BRANCH) ou intercesseur (INTERCESSOR) ; vide = tous */
  @IsOptional()
  @IsIn(['BRANCH', 'INTERCESSOR'])
  owner?: 'BRANCH' | 'INTERCESSOR';

  /** Recherche : ministère, branche, intercesseur, titulaire, référence */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Sans tri choisi : demandes en attente d'abord, puis les plus récentes. */
  @IsOptional()
  @IsIn(ADMIN_WITHDRAWAL_SORTS)
  sort?: (typeof ADMIN_WITHDRAWAL_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export class WithdrawalReasonDto {
  @Transform(trim)
  @IsString({ message: 'Le motif est obligatoire.' })
  @MinLength(3, { message: 'Le motif est obligatoire.' })
  @MaxLength(500)
  reason!: string;
}

export class WithdrawalPayDto {
  @Transform(trim)
  @IsString({ message: 'La référence du transfert est obligatoire.' })
  @MinLength(3, { message: 'La référence du transfert est obligatoire.' })
  @MaxLength(120)
  providerReference!: string;
}

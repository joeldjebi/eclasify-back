import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { PayoutMethod, WithdrawalStatus } from '../../generated/prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateWithdrawalDto {
  @ApiProperty({ description: 'Branche dont on retire le solde' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ description: 'Montant dans la devise du portefeuille' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(1_000_000_000)
  amount!: number;

  @ApiProperty({ enum: PayoutMethod })
  @IsEnum(PayoutMethod)
  method!: PayoutMethod;

  @ApiProperty({
    description: 'Opérateur Mobile Money ou banque',
    maxLength: 80,
  })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  provider!: string;

  @ApiProperty({
    description: 'Numéro Mobile Money (E.164) ou RIB / IBAN',
    maxLength: 60,
  })
  @Transform(trim)
  @IsString()
  @MinLength(6)
  @MaxLength(60)
  destination!: string;

  @ApiProperty({ description: 'Titulaire du compte', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  holderName!: string;

  @ApiPropertyOptional({ maxLength: 280 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(280)
  note?: string;
}

export const ORG_WITHDRAWAL_SORTS = ['createdAt', 'amount', 'status'] as const;

export class OrgWithdrawalListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(WithdrawalStatus)
  status?: WithdrawalStatus;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(ORG_WITHDRAWAL_SORTS)
  sort?: (typeof ORG_WITHDRAWAL_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export const ORG_SEED_SORTS = ['createdAt', 'amount', 'net'] as const;

/** Historique des semences reçues (page, recherche, période, branche, tri). */
export class OrgSeedHistoryQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(ORG_SEED_SORTS)
  sort?: (typeof ORG_SEED_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

import {
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { PaymentMethodType } from '../../generated/prisma/client';

export class CreatePaymentMethodDto {
  /** Code interne, ex : ORANGE_MONEY */
  @Matches(/^[A-Z0-9_]{2,40}$/)
  code!: string;

  /** Nom affiché, ex : Orange Money */
  @IsString()
  @MinLength(2)
  name!: string;

  @IsEnum(PaymentMethodType)
  type!: PaymentMethodType;

  /** Code de l'opérateur chez FineoPay */
  @IsOptional()
  @IsString()
  fineopayCode?: string;

  /** Frais de l'agrégateur en % */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  feeRate?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

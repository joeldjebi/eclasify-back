import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { ServiceFeeBearer } from '../../generated/prisma/client';

/** Qui paie les frais de service, par type de paiement (choix du ministère). */
export class UpdateServiceFeeSettingsDto {
  @ApiPropertyOptional({ enum: ServiceFeeBearer })
  @IsOptional()
  @IsEnum(ServiceFeeBearer)
  seedFeeBearer?: ServiceFeeBearer;

  @ApiPropertyOptional({ enum: ServiceFeeBearer })
  @IsOptional()
  @IsEnum(ServiceFeeBearer)
  shopFeeBearer?: ServiceFeeBearer;

  @ApiPropertyOptional({ enum: ServiceFeeBearer })
  @IsOptional()
  @IsEnum(ServiceFeeBearer)
  ticketFeeBearer?: ServiceFeeBearer;
}

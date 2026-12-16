import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateSeedDto {
  /** Un seul parmi teachingId, liveId, organizationId. */
  @ApiPropertyOptional({ description: 'Message (enseignement) visé' })
  @IsOptional()
  @IsUUID()
  teachingId?: string;

  @ApiPropertyOptional({ description: 'Live visé' })
  @IsOptional()
  @IsUUID()
  liveId?: string;

  @ApiPropertyOptional({
    description: 'Église (église mère de l’organisation)',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiProperty({
    description: 'Montant dans la devise du pays (entier pour le XOF)',
  })
  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({ maxLength: 280 })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  message?: string;

  /** Où revenir après le paiement : le site (par défaut) ou l'app mobile. */
  @ApiPropertyOptional({ enum: ['web', 'app'] })
  @IsOptional()
  @IsIn(['web', 'app'])
  client?: 'web' | 'app';
}

export class SeedListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

export class OrgSeedListQueryDto extends SeedListQueryDto {
  @ApiPropertyOptional({ enum: ['SUCCEEDED', 'PENDING', 'FAILED', 'EXPIRED'] })
  @IsOptional()
  @IsIn(['SUCCEEDED', 'PENDING', 'FAILED', 'EXPIRED'])
  status?: 'SUCCEEDED' | 'PENDING' | 'FAILED' | 'EXPIRED';
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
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

  /** Canal de paiement (code renvoyé par le devis) : obligatoire avec FineoPay PSP, ignoré avec FineoPay Lien. */
  @ApiPropertyOptional({ description: 'Canal de paiement (FineoPay PSP)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;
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

/** « Mes semences » : filtre facultatif par période (ex. le mois en cours de l'app). */
export class MySeedListQueryDto extends SeedListQueryDto {
  @ApiPropertyOptional({
    description:
      'Début de période inclus (ISO 8601) : date de paiement, sinon de création',
  })
  @IsOptional()
  @IsDateString({}, { message: 'Date invalide (format ISO 8601).' })
  from?: string;

  @ApiPropertyOptional({ description: 'Fin de période exclue (ISO 8601)' })
  @IsOptional()
  @IsDateString({}, { message: 'Date invalide (format ISO 8601).' })
  to?: string;
}

export class OrgSeedListQueryDto extends SeedListQueryDto {
  @ApiPropertyOptional({ enum: ['SUCCEEDED', 'PENDING', 'FAILED', 'EXPIRED'] })
  @IsOptional()
  @IsIn(['SUCCEEDED', 'PENDING', 'FAILED', 'EXPIRED'])
  status?: 'SUCCEEDED' | 'PENDING' | 'FAILED' | 'EXPIRED';
}

/** Devis des frais de service (public) : avant de payer, détail prix / frais / total. */
export class FeeQuoteQueryDto {
  @ApiProperty({ description: 'Branche qui reçoit le paiement' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ description: 'Prix (semence, article, billet)' })
  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({
    enum: ['SEED', 'PURCHASE', 'TICKET'],
    default: 'SEED',
  })
  @IsOptional()
  @IsIn(['SEED', 'PURCHASE', 'TICKET'])
  type?: 'SEED' | 'PURCHASE' | 'TICKET';

  @ApiPropertyOptional({
    description:
      'Canal de paiement choisi (FineoPay PSP : code d’un canal de `channels`) ; ignoré avec FineoPay Lien',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;
}

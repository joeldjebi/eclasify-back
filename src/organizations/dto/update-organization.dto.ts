import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';
import { FinancialMode } from '../../generated/prisma/client';

export class UpdateOrganizationDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsUrl()
  logoUrl?: string;

  /** Les contenus des branches doivent être validés par l'église mère */
  @IsOptional()
  @IsBoolean()
  requireContentApproval?: boolean;

  /** Répartition de l'argent entre branches (le mode SHARED arrive en V2) */
  @IsOptional()
  @IsIn([FinancialMode.CENTRALIZED, FinancialMode.DECENTRALIZED])
  financialMode?: FinancialMode;
}

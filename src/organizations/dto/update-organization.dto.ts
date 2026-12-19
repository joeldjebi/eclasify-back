import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { FinancialMode } from '../../generated/prisma/client';
import { AcronymField } from './acronym';
import {
  FacebookPageField,
  TiktokUsernameField,
  YoutubeChannelField,
} from './live-channels';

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

  /** Sigle du ministère (ex : MPV) ; `null` ou "" le retire. */
  @AcronymField()
  acronym?: string | null;

  /**
   * Logo : identifiant d'une image (IMAGE, prête) envoyée via POST /branches/:branchId/media.
   * `null` retire le logo.
   */
  @IsOptional()
  @IsUUID()
  logoMediaId?: string | null;

  /**
   * Logo par lien : adresse https:// d'une image (1000 caractères au plus). Remplace le logo
   * envoyé. `null` ou "" retire le lien.
   */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  logoUrl?: string | null;

  /** Les contenus des branches doivent être validés par l'église mère */
  @IsOptional()
  @IsBoolean()
  requireContentApproval?: boolean;

  /** Sous-titres générés publiés sans relecture (défaut : oui) ; sinon brouillon jusqu'à publication */
  @IsOptional()
  @IsBoolean()
  subtitlesAutoPublish?: boolean;

  /** Répartition de l'argent entre branches (le mode SHARED arrive en V2) */
  @IsOptional()
  @IsIn([FinancialMode.CENTRALIZED, FinancialMode.DECENTRALIZED])
  financialMode?: FinancialMode;

  /** Chaîne YouTube (lives) ; `null` ou "" la retire. */
  @YoutubeChannelField()
  youtubeChannelUrl?: string | null;

  /** Page Facebook (lives) ; `null` ou "" la retire. */
  @FacebookPageField()
  facebookPageUrl?: string | null;

  /** Nom d'utilisateur TikTok, sans @ ; `null` ou "" le retire. */
  @TiktokUsernameField()
  tiktokUsername?: string | null;
}

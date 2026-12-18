import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { VerificationStatus } from '../../../generated/prisma/client';
import { OFFERING_MESSAGE_MAX } from '../offering-rules';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Devis d'une offrande : `GET /me/prayer-requests/:id/offering-quote`. */
export class OfferingQuoteQueryDto {
  @IsUUID()
  intercessorId!: string;

  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;

  /** Canal de paiement (FineoPay PSP) ; ignoré avec FineoPay Lien */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;
}

export class CreateOfferingDto {
  @IsUUID()
  intercessorId!: string;

  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;

  /** Message facultatif à l'intercesseur (280 caractères) */
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(OFFERING_MESSAGE_MAX)
  message?: string;

  /** Anonyme : l'intercesseur voit « Un fidèle » */
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;

  /** Où revenir après le paiement : le site (par défaut) ou l'app mobile */
  @IsOptional()
  @Matches(/^(web|app)$/)
  client?: 'web' | 'app';
}

export class OfferingListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @IsUUID()
  cursor?: string;
}

/** Vérification d'identité : champs texte (le selfie est le fichier `selfie` du formulaire multipart). */
export class SubmitKycDto {
  @trimmed()
  @IsString({ message: 'Indiquez votre nom et vos prénoms.' })
  @MinLength(3, { message: 'Indiquez votre nom et vos prénoms.' })
  @MaxLength(120)
  fullName!: string;

  /** Type de pièce (facultatif) : carte d'identité, passeport, permis… */
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(40)
  idType?: string;

  @trimmed()
  @IsString({ message: 'Indiquez le numéro de votre pièce d’identité.' })
  @MinLength(4, { message: 'Indiquez le numéro de votre pièce d’identité.' })
  @MaxLength(60)
  idNumber!: string;
}

export class WithdrawalQuoteQueryDto {
  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;
}

export class CreateIntercessorWithdrawalDto {
  @Type(() => Number)
  @IsInt({ message: 'Le montant doit être un nombre entier.' })
  @Min(1)
  @Max(100_000_000)
  amount!: number;

  /** Numéro Mobile Money au format international (+2250700000000) */
  @trimmed()
  @IsString()
  @MaxLength(20)
  phone!: string;

  /** Opérateur Mobile Money (ex : Orange Money, Wave, MTN) */
  @trimmed()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  operator!: string;
}

export class WalletQueryDto extends OfferingListQueryDto {}

/** Super Admin : file des vérifications d'identité. */
export class AdminKycQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  /** Recherche : nom affiché, nom déclaré, e-mail ou téléphone du compte */
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class ReviewKycDto {
  @IsEnum(VerificationStatus)
  status!: VerificationStatus;

  /** Motif (obligatoire en cas de refus) */
  @IsOptional()
  @trimmed()
  @IsString()
  @MaxLength(500)
  note?: string;
}

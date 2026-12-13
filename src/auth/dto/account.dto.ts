import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

/** Motifs de suppression proposés par l'app (aucune donnée personnelle). */
export const DELETION_REASONS = [
  'NOT_USEFUL',
  'PRIVACY',
  'TOO_MANY_NOTIFICATIONS',
  'OTHER_ACCOUNT',
  'TECHNICAL_ISSUES',
  'OTHER',
] as const;
export type DeletionReason = (typeof DELETION_REASONS)[number];

const lowerTrim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

export class DeleteAccountDto {
  /** Code reçu par SMS (comptes avec numéro) */
  @IsOptional()
  @Matches(/^(\d{4}|\d{6})$/, { message: 'Code invalide.' })
  code?: string;

  /** Mot de passe (comptes du back-office) */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;

  /** Motif facultatif : NOT_USEFUL, PRIVACY, TOO_MANY_NOTIFICATIONS, OTHER_ACCOUNT, TECHNICAL_ISSUES, OTHER */
  @IsOptional()
  @IsIn(DELETION_REASONS)
  reason?: DeletionReason;

  /** true : anonymisation immédiate ; sinon dans le délai de grâce (30 jours par défaut) */
  @IsOptional()
  @IsBoolean()
  immediate?: boolean;
}

export class RecoveryRequestDto {
  /** E-mail de secours enregistré dans le profil */
  @lowerTrim()
  @IsEmail({}, { message: 'Adresse e-mail invalide.' })
  @MaxLength(254)
  email!: string;
}

export class RecoveryCheckDto extends RecoveryRequestDto {
  /** Code à 6 chiffres reçu par e-mail */
  @Matches(/^\d{6}$/, { message: 'Le code reçu par e-mail compte 6 chiffres.' })
  code!: string;
}

export class RecoveryVerifyDto extends RecoveryCheckDto {
  /** Pays du nouveau numéro (ISO 2 lettres), ex : CI */
  @IsString()
  @Length(2, 2)
  country!: string;

  /** Nouveau numéro, ex : 0700000000 (le code SMS a été demandé avec POST /auth/otp/request) */
  @IsString()
  @Matches(/^[+\d\s.-]{6,20}$/)
  newPhone!: string;

  /** Code reçu par SMS sur le nouveau numéro */
  @Matches(/^(\d{4}|\d{6})$/, { message: 'Code SMS invalide.' })
  phoneCode!: string;
}

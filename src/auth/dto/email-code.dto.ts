import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength } from 'class-validator';

const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RequestEmailCodeDto {
  @Transform(trimLower)
  @IsEmail({}, { message: 'Adresse e-mail invalide.' })
  @MaxLength(254)
  email!: string;
}

export class VerifyEmailCodeDto extends RequestEmailCodeDto {
  /** Code à 6 chiffres reçu par e-mail */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'Code invalide.' })
  code!: string;
}

/** Ajout de l'e-mail au compte connecté : étape 1 (l'adresse reçoit le code) */
export class RequestEmailChangeDto extends RequestEmailCodeDto {}

/** Ajout de l'e-mail au compte connecté : étape 2 */
export class VerifyEmailChangeDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'Code invalide.' })
  code!: string;
}

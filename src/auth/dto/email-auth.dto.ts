import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class ForgotPasswordDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  /** Jeton reçu dans le lien de l'e-mail */
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;

  /** Mêmes règles que l'inscription : au moins 8 caractères */
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class VerifyEmailDto {
  /** Jeton reçu dans le lien de l'e-mail */
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;
}

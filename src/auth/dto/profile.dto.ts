import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName?: string;

  /** Adresse e-mail (connexion au back-office) */
  @IsOptional()
  @IsEmail()
  email?: string;
}

export class ChangePasswordDto {
  /** Obligatoire si un mot de passe existe déjà */
  @IsOptional()
  @IsString()
  currentPassword?: string;

  /** Au moins 8 caractères */
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}

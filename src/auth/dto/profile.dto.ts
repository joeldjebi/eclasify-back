import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/** Texte facultatif : espaces retirés, chaîne vide → null (pour effacer). */
const TrimOrNull = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  );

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

  /** Titre public de prédicateur, ex : « Pasteur principal » ; null ou "" pour l'effacer */
  @IsOptional()
  @TrimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(80)
  preacherTitle?: string | null;

  /** Courte présentation publique (page Pasteur) ; null ou "" pour l'effacer */
  @IsOptional()
  @TrimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  bio?: string | null;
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

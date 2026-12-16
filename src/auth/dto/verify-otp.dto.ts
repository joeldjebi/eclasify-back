import { IsBoolean, IsOptional, Matches } from 'class-validator';
import { RequestOtpDto } from './request-otp.dto';

export class VerifyOtpDto extends RequestOtpDto {
  /** Code reçu par SMS (4 chiffres, ou 6 si OTP_LENGTH=6) */
  @Matches(/^(\d{4}|\d{6})$/, { message: 'Code invalide.' })
  code!: string;

  /**
   * Le fidèle a coché « J'accepte les conditions générales d'utilisation et la politique de
   * confidentialité ». Facultatif côté API (anciennes versions de l'app et site ne l'envoient pas) :
   * à true, l'acceptation est enregistrée à la création du compte, ou pour un compte qui n'en a pas encore.
   */
  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;
}

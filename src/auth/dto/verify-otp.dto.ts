import { Matches } from 'class-validator';
import { RequestOtpDto } from './request-otp.dto';

export class VerifyOtpDto extends RequestOtpDto {
  /** Code reçu par SMS (4 chiffres, ou 6 si OTP_LENGTH=6) */
  @Matches(/^(\d{4}|\d{6})$/, { message: 'Code invalide.' })
  code!: string;
}

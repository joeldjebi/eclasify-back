import { Matches } from 'class-validator';
import { RequestOtpDto } from './request-otp.dto';

export class VerifyOtpDto extends RequestOtpDto {
  /** Code reçu par SMS (4 chiffres) */
  @Matches(/^\d{4}$/)
  code!: string;
}

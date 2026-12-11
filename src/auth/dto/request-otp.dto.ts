import { IsString, Length, Matches } from 'class-validator';

export class RequestOtpDto {
  /** Code ISO du pays (2 lettres), ex : CI */
  @IsString()
  @Length(2, 2)
  country!: string;

  /** Numéro de téléphone, ex : 0700000000 */
  @IsString()
  @Matches(/^[+\d\s.-]{6,20}$/)
  phone!: string;
}

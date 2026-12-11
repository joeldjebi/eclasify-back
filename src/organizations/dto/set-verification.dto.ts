import {
  IsEnum,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { VerificationStatus } from '../../generated/prisma/client';

export class SetVerificationDto {
  @IsEnum(VerificationStatus)
  status!: VerificationStatus;

  /** Motif : obligatoire pour un refus ou une suspension, facultatif sinon */
  @ValidateIf(
    (o: SetVerificationDto) =>
      o.status === VerificationStatus.REJECTED ||
      o.status === VerificationStatus.SUSPENDED ||
      o.note !== undefined,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note?: string;
}

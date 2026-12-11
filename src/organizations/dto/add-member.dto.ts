import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { BranchRoleType } from '../../generated/prisma/client';

export class AddMemberDto {
  /** Pays du numéro (code ISO à 2 lettres), ex : CI */
  @IsString()
  @Length(2, 2)
  country!: string;

  /** Numéro du membre ; il se connectera au back-office par code OTP */
  @IsString()
  @Matches(/^[+\d\s.-]{6,20}$/)
  phone!: string;

  @IsEnum(BranchRoleType)
  role!: BranchRoleType;

  /** Utilisés seulement si le compte n'existe pas encore */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  lastName?: string;
}

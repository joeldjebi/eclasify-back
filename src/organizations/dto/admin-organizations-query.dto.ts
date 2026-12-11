import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { VerificationStatus } from '../../generated/prisma/client';

export class AdminOrganizationsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  /** Code ISO du pays, ex : CI */
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  /** Recherche dans le nom */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

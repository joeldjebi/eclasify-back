import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { SORT_ORDERS, type SortOrder } from '../../common/dto/sort-query';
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

  /** createdAt (par défaut), name */
  @IsOptional()
  @IsIn(['createdAt', 'name'])
  sort?: 'createdAt' | 'name';

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

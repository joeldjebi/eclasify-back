import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { TeachingStatus } from '../../generated/prisma/client';

export class BranchTeachingsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(TeachingStatus)
  status?: TeachingStatus;
}

export class PublicTeachingsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  @IsOptional()
  @IsUUID()
  seriesId?: string;

  /** Recherche dans le titre */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class PublicOrganizationsQueryDto extends PaginationQueryDto {
  /** Code ISO du pays, ex : CI */
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class ListenDto {
  /** Secondes écoutées pendant cette session d'écoute */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86_400)
  secondsListened?: number;
}

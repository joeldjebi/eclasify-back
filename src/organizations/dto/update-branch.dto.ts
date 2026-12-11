import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { CreateBranchDto } from './create-branch.dto';

export class UpdateBranchDto extends PartialType(CreateBranchDto) {
  /** false = désactiver la branche (elle n'est jamais supprimée) */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

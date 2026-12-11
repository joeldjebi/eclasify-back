import { Type } from 'class-transformer';
import { IsIn, IsOptional } from 'class-validator';

export class DashboardQueryDto {
  /** Période des statistiques d'écoute, en jours */
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90])
  days: number = 30;
}

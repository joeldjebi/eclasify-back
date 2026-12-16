import {
  IsBoolean,
  IsISO8601,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

/** Position d'écoute envoyée par l'app (reprise de lecture). */
export class SaveProgressDto {
  /** Position atteinte, en secondes */
  @IsInt()
  @Min(0)
  @Max(172_800)
  positionSec: number;

  /** Durée de l'enseignement connue par l'app, en secondes */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(172_800)
  durationSec?: number;

  /**
   * Temps réellement écouté, cumulé pour cet enseignement (secondes de média, sans les sauts ;
   * à 2x, 60 s réelles comptent 120 s). Ne diminue jamais côté serveur. Les clients à jour
   * l'envoient avec chaque position ; absent (ancien client), le serveur le déduit de la position.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(172_800)
  listenedSec?: number;

  /** Écoute terminée ; absent, le serveur le déduit (95 % de la durée ou moins de 5 s restantes) */
  @IsOptional()
  @IsBoolean()
  completed?: boolean;

  /**
   * Date de l'écoute sur l'appareil (ISO 8601). Une position plus ancienne que celle déjà
   * enregistrée est ignorée ; une date future est ramenée à maintenant.
   */
  @IsOptional()
  @IsISO8601()
  updatedAt?: string;
}

export class HistoryQueryDto extends PaginationQueryDto {}

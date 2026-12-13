import { applyDecorators } from '@nestjs/common';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { SEED_PATTERN } from '../../common/utils/seeded-order';
import { DEVICE_ID_PATTERN } from '../../engagement/visitor-hasher';
import { TeachingStatus } from '../../generated/prisma/client';

/**
 * Graine d'ordre aléatoire (ex : générée par l'app à chaque ouverture) :
 * présente, la liste est mélangée de façon stable d'une page à l'autre ;
 * absente, l'ordre habituel est gardé (date ou nom).
 */
export function SeedField() {
  return applyDecorators(
    IsOptional(),
    Matches(SEED_PATTERN, {
      message: 'seed : 1 à 64 lettres, chiffres, « - » ou « _ ».',
    }),
  );
}

/** Slug de thème : minuscules, chiffres et tirets. */
export const THEME_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Identifiant d'appareil de l'app (fidèle anonyme), généré à l'installation. */
export function DeviceIdField() {
  return applyDecorators(
    IsOptional(),
    Matches(DEVICE_ID_PATTERN, {
      message: 'deviceId : 8 à 128 lettres, chiffres, « - » ou « _ ».',
    }),
  );
}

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

  /** Slug d'un thème, ex : « priere » */
  @IsOptional()
  @Matches(THEME_SLUG_PATTERN, { message: 'theme : slug de thème invalide.' })
  theme?: string;

  /** Ordre aléatoire stable (ignoré avec seriesId : les épisodes restent dans l'ordre) */
  @SeedField()
  seed?: string;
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

  /** Ordre aléatoire stable ; sans graine, ordre alphabétique */
  @SeedField()
  seed?: string;
}

export class PublicOrganizationQueryDto {
  /** Ordre aléatoire stable des séries du ministère ; sans graine, les plus récentes d'abord */
  @SeedField()
  seed?: string;
}

export class ListenDto {
  /** Secondes écoutées pendant cette session d'écoute */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86_400)
  secondsListened?: number;

  /** Position atteinte (secondes) : si elle dépasse le seuil, une écoute qualifiée est comptée */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(172_800)
  positionSec?: number;

  /** Identifiant d'appareil (fidèle anonyme) : une écoute qualifiée par appareil et par jour */
  @DeviceIdField()
  deviceId?: string;
}

/** Écoute qualifiée (≥ 25 % de la durée ou ≥ 10 min), sans écoute brute. */
export class QualifyListenDto {
  /** Position atteinte dans l'enseignement, en secondes */
  @IsInt()
  @Min(0)
  @Max(172_800)
  positionSec!: number;

  @DeviceIdField()
  deviceId?: string;
}

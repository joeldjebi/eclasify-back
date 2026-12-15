import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  LivePlatform,
  LiveReviewStatus,
  LiveStatus,
} from '../../generated/prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const emptyToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const v = value.trim();
  return v === '' ? null : v;
};

export class DetectLiveDto {
  @Transform(trim)
  @IsString({ message: 'Collez le lien du live.' })
  @MinLength(4, { message: 'Collez le lien du live.' })
  @MaxLength(600, { message: 'Ce lien est trop long.' })
  url!: string;
}

export class CreateLiveDto extends DetectLiveDto {
  /** Facultatif : détectée à partir du lien ; si elle est donnée, elle doit correspondre au lien. */
  @IsOptional()
  @IsEnum(LivePlatform, {
    message: 'Plateforme inconnue : YouTube, Facebook ou TikTok.',
  })
  platform?: LivePlatform;

  @Transform(trim)
  @IsString({ message: 'Donnez un titre au live.' })
  @MinLength(2, { message: 'Donnez un titre au live (2 caractères minimum).' })
  @MaxLength(160, {
    message: 'Le titre est trop long (160 caractères maximum).',
  })
  title!: string;

  @Transform(emptyToNull)
  @IsOptional()
  @IsString()
  @MaxLength(2000, {
    message: 'La description est trop longue (2000 caractères maximum).',
  })
  description?: string | null;

  /** Branche concernée ; vide = tout le ministère (administrateur du ministère). */
  @IsOptional()
  @IsUUID('all', { message: 'Branche invalide.' })
  branchId?: string | null;

  /** Date et heure prévues (ISO 8601). */
  @IsOptional()
  @IsDateString({}, { message: 'Date et heure du live invalides.' })
  scheduledAt?: string;

  /** « Maintenant » : le live passe tout de suite en direct. */
  @IsOptional()
  @IsBoolean()
  startNow?: boolean;
}

export class UpdateLiveDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(4, { message: 'Collez le lien du live.' })
  @MaxLength(600, { message: 'Ce lien est trop long.' })
  url?: string;

  @IsOptional()
  @IsEnum(LivePlatform, {
    message: 'Plateforme inconnue : YouTube, Facebook ou TikTok.',
  })
  platform?: LivePlatform;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Donnez un titre au live (2 caractères minimum).' })
  @MaxLength(160, {
    message: 'Le titre est trop long (160 caractères maximum).',
  })
  title?: string;

  @Transform(emptyToNull)
  @IsOptional()
  @IsString()
  @MaxLength(2000, {
    message: 'La description est trop longue (2000 caractères maximum).',
  })
  description?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'Branche invalide.' })
  branchId?: string | null;

  /** Reprogrammer (ISO 8601) ; null retire l'heure prévue. */
  @IsOptional()
  @IsDateString({}, { message: 'Date et heure du live invalides.' })
  scheduledAt?: string | null;
}

export class PublicLivesQueryDto {
  @IsOptional()
  @IsIn([LiveStatus.LIVE, LiveStatus.SCHEDULED], {
    message: 'Statut attendu : LIVE ou SCHEDULED.',
  })
  status?: 'LIVE' | 'SCHEDULED';
}

export class ManageLivesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(LiveStatus, { message: 'Statut attendu : SCHEDULED, LIVE ou ENDED.' })
  status?: LiveStatus;
}

export class ModerateLiveDto {
  @IsIn(['end', 'hide', 'unhide'], {
    message: 'Action attendue : end, hide ou unhide.',
  })
  action!: 'end' | 'hide' | 'unhide';

  @ValidateIf((o: ModerateLiveDto) => o.action === 'hide')
  @Transform(trim)
  @IsString({ message: 'Indiquez le motif du masquage.' })
  @MinLength(3, {
    message: 'Indiquez le motif du masquage (3 caractères minimum).',
  })
  @MaxLength(500, {
    message: 'Le motif est trop long (500 caractères maximum).',
  })
  reason?: string;
}

/** Validation Eclesify d'un live (Super Admin). */
export class ReviewLiveDto {
  @IsIn(['approve', 'reject'], {
    message: 'Action attendue : approve ou reject.',
  })
  action!: 'approve' | 'reject';

  /** Motif (obligatoire pour refuser), communiqué à l'église */
  @ValidateIf((o: ReviewLiveDto) => o.action === 'reject')
  @Transform(trim)
  @IsString({ message: 'Indiquez le motif du refus.' })
  @MinLength(3, {
    message: 'Indiquez le motif du refus (3 caractères minimum).',
  })
  @MaxLength(500, {
    message: 'Le motif est trop long (500 caractères maximum).',
  })
  reason?: string;
}

export class PendingLivesQueryDto extends PaginationQueryDto {
  /** PENDING (par défaut), APPROVED ou REJECTED */
  @IsOptional()
  @IsEnum(LiveReviewStatus)
  reviewStatus?: LiveReviewStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class LiveTrustDto {
  @IsBoolean({ message: 'Indiquez true ou false.' })
  liveTrusted!: boolean;
}

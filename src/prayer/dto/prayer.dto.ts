import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  PrayerContactChannel,
  PrayerStatus,
  PrayerVisibility,
  PrayerWallStatus,
} from '../../generated/prisma/client';
import {
  cleanPrayerText,
  PRAYER_NOTE_MAX,
  PRAYER_TEXT_MAX,
  PRAYER_TEXT_MIN,
  PRAYER_WALL_TEXT_MAX,
} from '../prayer-rules';

const cleaned = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? cleanPrayerText(value) : value,
  );

const trimOrUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

const upper = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  );

/** Pagination par curseur (identifiant du dernier élément reçu). */
export class PrayerCursorDto {
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

/** Historique des prières : `before` (ISO) pagine vers le passé. */
export class PrayerLogQueryDto {
  @IsOptional()
  @IsISO8601()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

export class PrayerNotificationsDto {
  @IsBoolean()
  notifyOnPrayer!: boolean;
}

export class CreatePrayerRequestDto {
  /** Église destinataire (vérifiée) ; facultative si la demande est envoyée aux intercesseurs */
  @IsOptional()
  @IsUUID(undefined, {
    message: 'Choisissez l’église qui recevra votre demande.',
  })
  organizationId?: string;

  /** Envoyer aussi (ou seulement) la demande aux intercesseurs validés */
  @IsOptional()
  @IsBoolean()
  toIntercessors: boolean = false;

  /** Consentement explicite à la lecture du texte complet par les intercesseurs (obligatoire si toIntercessors) */
  @IsOptional()
  @IsBoolean()
  intercessorConsent?: boolean;

  /** Slug d'un besoin de catalog/needs ; absent, null ou « other » : « Autre » */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(80)
  needSlug?: string | null;

  @cleaned()
  @IsString({ message: 'Écrivez votre demande de prière.' })
  @MinLength(PRAYER_TEXT_MIN, { message: 'Écrivez votre demande de prière.' })
  @MaxLength(PRAYER_TEXT_MAX, {
    message: `Votre demande ne peut pas dépasser ${PRAYER_TEXT_MAX} caractères.`,
  })
  text!: string;

  /** PASTOR_ONLY (par défaut) ou PRAYER_TEAM */
  @IsOptional()
  @upper()
  @IsEnum(PrayerVisibility, {
    message: 'Choisissez qui peut lire votre demande.',
  })
  visibility: PrayerVisibility = PrayerVisibility.PASTOR_ONLY;

  /** L'église voit « Un fidèle » : ni nom, ni numéro, ni photo */
  @IsOptional()
  @IsBoolean()
  anonymous: boolean = false;

  /** Autoriser l'église à me recontacter (impossible en mode anonyme) */
  @IsOptional()
  @IsBoolean()
  contactMe: boolean = false;

  /** CALL ou WHATSAPP, obligatoire si contactMe */
  @IsOptional()
  @upper()
  @IsEnum(PrayerContactChannel, {
    message: 'Choisissez comment vous recontacter : appel ou WhatsApp.',
  })
  contactChannel?: PrayerContactChannel;

  /** Publier aussi une version sur le mur de prière (après validation par l'église) */
  @IsOptional()
  @IsBoolean()
  shareOnWall: boolean = false;

  /** Version publique (280 caractères au maximum) ; le texte lui-même s'il est assez court */
  @IsOptional()
  @cleaned()
  @IsString()
  @MaxLength(PRAYER_WALL_TEXT_MAX, {
    message: `La version publique ne peut pas dépasser ${PRAYER_WALL_TEXT_MAX} caractères.`,
  })
  wallText?: string;

  /** Afficher « Anonyme » sur le mur (par défaut : la valeur de `anonymous`) */
  @IsOptional()
  @IsBoolean()
  wallAnonymous?: boolean;
}

export class PrayerListQueryDto extends PrayerCursorDto {
  /** Back-office : RECEIVED, PRAYED, ANSWERED ou CLOSED (tous par défaut) */
  @IsOptional()
  @upper()
  @IsEnum(PrayerStatus)
  status?: PrayerStatus;

  /** Slug d'un besoin, ou « other » */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  need?: string;
}

export class PrayerNoteDto {
  /** Note interne (1 000 caractères), jamais montrée au fidèle ; vide ou null : effacée */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @cleaned()
  @IsString()
  @MaxLength(PRAYER_NOTE_MAX, {
    message: `La note ne peut pas dépasser ${PRAYER_NOTE_MAX} caractères.`,
  })
  note!: string | null;
}

export class PrayerAssignDto {
  /** Membre de l'équipe de prière à qui confier la demande ; null : retirer */
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  userId!: string | null;
}

export class PrayerReportDto {
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const WALL_MODERATION_ACTIONS = ['approve', 'reject'] as const;

export class ModerateWallPostDto {
  @IsIn(WALL_MODERATION_ACTIONS)
  action!: (typeof WALL_MODERATION_ACTIONS)[number];

  /** Motif du refus, communiqué à l'auteur (500 caractères au maximum) */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class WallListQueryDto extends PrayerCursorDto {
  /** Seulement les publications de cette église */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** « intercessors » : seulement les publications sans église (demandes aux intercesseurs) */
  @IsOptional()
  @IsIn(['intercessors'])
  scope?: 'intercessors';
}

export class OrgWallQueryDto extends PrayerCursorDto {
  /** PENDING (par défaut), APPROVED ou REJECTED */
  @IsOptional()
  @upper()
  @IsEnum(PrayerWallStatus)
  status: PrayerWallStatus = PrayerWallStatus.PENDING;
}

export class AdminWallQueryDto {
  /** hidden : file de modération (masquées) ; all : toutes les publications approuvées */
  @IsOptional()
  @IsIn(['hidden', 'all'])
  scope: 'hidden' | 'all' = 'hidden';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class AdminWallVisibilityDto {
  @IsBoolean()
  hidden!: boolean;

  /** Motif, obligatoire pour masquer */
  @IsOptional()
  @trimOrUndefined()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

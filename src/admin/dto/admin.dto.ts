import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  QueryBoolean,
  SORT_ORDERS,
  type SortOrder,
} from '../../common/dto/sort-query';
import {
  BranchRoleType,
  ContentGenre,
  PaymentStatus,
  PaymentType,
  SeriesType,
  TeachingStatus,
} from '../../generated/prisma/client';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const trimOrUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

// ── Tableau de bord ───────────────────────────

export const STATS_PERIODS = [7, 30, 90] as const;

export class AdminStatsQueryDto {
  /** Période glissante en jours : 7, 30 (par défaut) ou 90 */
  @IsOptional()
  @Type(() => Number)
  @IsIn(STATS_PERIODS)
  days: (typeof STATS_PERIODS)[number] = 30;
}

// ── Utilisateurs ──────────────────────────────

export const ADMIN_USER_ROLES = [
  'BELIEVER',
  'PREACHER',
  'ORG_STAFF',
  'SUPER_ADMIN',
] as const;
export type AdminUserRole = (typeof ADMIN_USER_ROLES)[number];

export const ADMIN_USER_STATUSES = [
  'ACTIVE',
  'SUSPENDED',
  'DELETION_SCHEDULED',
  'DELETED',
] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];

export class AdminUsersQueryDto extends PaginationQueryDto {
  /** Nom, prénom, numéro de téléphone ou e-mail */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** BELIEVER (fidèle sans rôle), PREACHER, ORG_STAFF (au moins un rôle d'église), SUPER_ADMIN */
  @IsOptional()
  @IsIn(ADMIN_USER_ROLES)
  role?: AdminUserRole;

  /** ACTIVE, SUSPENDED, DELETION_SCHEDULED, DELETED (les comptes supprimés sont exclus par défaut) */
  @IsOptional()
  @IsIn(ADMIN_USER_STATUSES)
  status?: AdminUserStatus;

  /** Code ISO du pays, ex : CI */
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  /** createdAt (par défaut) ou name */
  @IsOptional()
  @IsIn(['createdAt', 'name'])
  sort?: 'createdAt' | 'name';

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

export class SetUserStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';

  /** Motif : obligatoire pour une suspension */
  @ValidateIf(
    (o: SetUserStatusDto) => o.status === 'SUSPENDED' || o.reason !== undefined,
  )
  @trim()
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif (3 caractères au moins).' })
  @MaxLength(500)
  reason?: string;
}

export class SetSuperAdminDto {
  @IsBoolean()
  value!: boolean;
}

// ── Prédications ──────────────────────────────

export class AdminTeachingsQueryDto extends PaginationQueryDto {
  /** Recherche dans le titre */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(TeachingStatus)
  status?: TeachingStatus;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  preacherId?: string;

  /** Enseignements d'une branche */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** Épisodes d'une série */
  @IsOptional()
  @IsUUID()
  seriesId?: string;

  /** Enseignements d'un serviteur de Dieu (identifiant de son profil) */
  @IsOptional()
  @IsUUID()
  servantId?: string;

  /** Signalés par des fidèles (true) ou jamais signalés (false) */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  reported?: boolean;

  /** Slug d'un thème */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  theme?: string;

  /** AUDIO ou VIDEO */
  @IsOptional()
  @IsIn(['AUDIO', 'VIDEO'])
  kind?: 'AUDIO' | 'VIDEO';

  /** Mis en avant (« À la une » ou dans une sélection) */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  featured?: boolean;

  /** Masqué par le Super Admin */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  hidden?: boolean;

  /** Genre : MESSAGE, FILM, DOCUMENTARY ou DRAMA */
  @IsOptional()
  @IsEnum(ContentGenre)
  genre?: ContentGenre;

  /** Premier film d'un ministère en attente de validation (true) */
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  filmReview?: boolean;

  /** createdAt (par défaut), publishedAt, title */
  @IsOptional()
  @IsIn(['createdAt', 'publishedAt', 'title'])
  sort?: 'createdAt' | 'publishedAt' | 'title';

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

export class ModerateTeachingDto {
  /** hide : retirer de l'app (catalogue, classements, partages) ; unhide : rétablir */
  @IsIn(['hide', 'unhide'])
  action!: 'hide' | 'unhide';

  /** Motif : obligatoire pour masquer (visible par l'église dans son journal) */
  @ValidateIf(
    (o: ModerateTeachingDto) => o.action === 'hide' || o.reason !== undefined,
  )
  @trim()
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif (3 caractères au moins).' })
  @MaxLength(500)
  reason?: string;
}

// ── Mise en avant ─────────────────────────────

export class SetFeaturedDto {
  /** Enseignement(s) « À la une », par ordre de priorité (le premier visible est affiché) */
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds!: string[];
}

export class CollectionItemsDto {
  /** Enseignements de la sélection, dans l'ordre d'affichage */
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds!: string[];
}

export class CreateCollectionDto {
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title!: string;

  /** Identifiant d'adresse (généré depuis le titre s'il est absent) */
  @IsOptional()
  @trimOrUndefined()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'slug : lettres minuscules, chiffres et tirets.',
  })
  @MaxLength(60)
  slug?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Début d'affichage (ISO 8601) ; null : dès maintenant */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  activeFrom?: string | null;

  /** Fin d'affichage (ISO 8601) ; null : sans fin */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  activeTo?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  teachingIds?: string[];
}

export class UpdateCollectionDto {
  @IsOptional()
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    message: 'slug : lettres minuscules, chiffres et tirets.',
  })
  @MaxLength(60)
  slug?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  activeFrom?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  activeTo?: string | null;
}

export class ReorderCollectionsDto {
  /** Toutes les sélections, dans le nouvel ordre */
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}

// ── Journal d'activité ────────────────────────

export class AdminAuditLogsQueryDto extends PaginationQueryDto {
  /** Auteur de l'action (identifiant d'utilisateur) */
  @IsOptional()
  @IsUUID()
  actor?: string;

  /** Action exacte ou préfixe, ex : « teaching » ou « teaching.publish » */
  @IsOptional()
  @Matches(/^[a-z_]+(\.[a-z_]+)*$/, { message: 'action : format invalide.' })
  action?: string;

  /** Type d'élément, ex : organization, teaching, user */
  @IsOptional()
  @Matches(/^[a-z_]{2,40}$/, { message: 'entityType : format invalide.' })
  entityType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  entityId?: string;

  /** Actions concernant ce ministère (lui-même, ses branches, enseignements, séries, commentaires…) */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Depuis cette date (ISO 8601, incluse) */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Jusqu'à cette date (ISO 8601) ; une date seule (AAAA-MM-JJ) inclut toute la journée */
  @IsOptional()
  @IsDateString()
  to?: string;
}

// ── Fiche d'un ministère ──────────────────────

/** Équipe d'un ministère : recherche (nom, téléphone, e-mail), filtre par rôle. */
export class AdminOrgTeamQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(BranchRoleType)
  role?: BranchRoleType;
}

/** Pasteurs (prédicateurs) d'un ministère : recherche par nom. */
export class AdminOrgPreachersQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

/** Séries et podcasts d'un ministère. */
export class AdminOrgSeriesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsEnum(SeriesType)
  type?: SeriesType;
}

/** Paiements reçus par un ministère (semences par défaut). */
export class AdminOrgPaymentsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PaymentType)
  type?: PaymentType;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;
}

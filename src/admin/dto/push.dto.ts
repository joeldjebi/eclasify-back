import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  PushCampaignStatus,
  PushDeliveryStatus,
} from '../../generated/prisma/client';
import { PUSH_IMAGE_PATTERN, PUSH_ROUTE_PATTERN } from '../../push/push-text';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const emptyToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

export class PushActivityDto {
  @IsIn(['active', 'inactive'])
  state!: 'active' | 'inactive';

  @IsInt()
  @Min(1)
  @Max(730)
  days!: number;
}

export class PushAudienceDto {
  @IsIn(['all', 'group', 'users'])
  mode!: 'all' | 'group' | 'users';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @Matches(/^[A-Za-z]{2}$/, { each: true })
  countries?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  cities?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  organizationIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  branchIds?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PushActivityDto)
  activity?: PushActivityDto;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(['IOS', 'ANDROID'], { each: true })
  platforms?: ('IOS' | 'ANDROID')[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  userIds?: string[];
}

export class PushAudienceRequestDto {
  @ValidateNested()
  @Type(() => PushAudienceDto)
  audience!: PushAudienceDto;

  /** Langue du message : ne garde que les appareils réglés dans cette langue (vide = toutes) */
  @IsOptional()
  @IsIn(['fr', 'en'])
  lang?: 'fr' | 'en';
}

export class PushMessageDto {
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string;

  /** Peut contenir {prenom} et {nom} */
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  body!: string;

  @IsOptional()
  @emptyToUndefined()
  @MaxLength(500)
  @Matches(PUSH_IMAGE_PATTERN)
  imageUrl?: string;

  /** Lien d'ouverture interne : eclesify://app/... */
  @IsOptional()
  @emptyToUndefined()
  @MaxLength(300)
  @Matches(PUSH_ROUTE_PATTERN)
  route?: string;

  @IsOptional()
  @IsIn(['fr', 'en'])
  lang?: 'fr' | 'en';
}

export class CreatePushCampaignDto extends PushMessageDto {
  @ValidateNested()
  @Type(() => PushAudienceDto)
  audience!: PushAudienceDto;

  /** Envoi programmé (ISO 8601, instant UTC ; Africa/Abidjan = UTC+0) ; vide = envoi immédiat */
  @IsOptional()
  @IsDateString()
  scheduledAt?: string;
}

/** Historique : filtre manuelles (console) / automatiques (publications, directs). */
export const PUSH_CAMPAIGN_SORTS = [
  'createdAt',
  'title',
  'recipientCount',
  'deviceCount',
  'sentCount',
  'failedCount',
  'openedCount',
] as const;

export class PushCampaignListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['manual', 'auto'])
  kind?: 'manual' | 'auto';

  @IsOptional()
  @IsEnum(PushCampaignStatus)
  status?: PushCampaignStatus;

  /** Recherche dans le titre et le message */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(PUSH_CAMPAIGN_SORTS)
  sort?: (typeof PUSH_CAMPAIGN_SORTS)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export class PushCampaignQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PushDeliveryStatus)
  status?: PushDeliveryStatus;
}
